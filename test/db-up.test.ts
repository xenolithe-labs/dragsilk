// `pnpm db:up` (scripts/db-up.ts): the global setup of this run started the throwaway container with it. Here: what it
// made, how it keeps the password, and that it refuses to start when a port is held by something else.
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { checkPorts, containerPortProblem, dbUp } from '../scripts/db-up.ts';
import { parseDbEnv } from '../scripts/dbenv.ts';
import { containerCopyPath, ensureAuthFile, ensureContainerCopy, newPassword, readAuthFile } from '../src/db/auth.ts';
import { testNeo } from './graph/helper.ts';
import { TEST_BOLT, TEST_CONTAINER, TEST_HTTP, realContainerState } from './global-setup.ts';
import { TEST_ENV } from '../scripts/testenv.ts';

const run = promisify(execFile);
/** A container name that is never started: one per worktree, so two test runs on one computer never look at each other's. */
const S9 = `dragsilk-test-s9-${TEST_ENV.suffix}`;
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'tracker-dbup-'));
  made.push(d);
  return d;
};

const envFor = (container: string, bolt: number, http: number, secrets: string) =>
  parseDbEnv({ DRAGSILK_DB_CONTAINER: container, DRAGSILK_DB_BOLT_PORT: String(bolt), DRAGSILK_DB_HTTP_PORT: String(http), DRAGSILK_DB_PROJECT: container, DRAGSILK_SECRETS_DIR: secrets, DRAGSILK_CONFIG: join(import.meta.dirname, '..', 'dragsilk.config.example.json'), DRAGSILK_HOME: join(secrets, 'home') });

describe('the container-port guard (H3)', () => {
  const env = { container: 'dragsilk-tracker-neo4j', boltPort: 7690, httpPort: 7476 };
  const b = (bolt: string, http: string) => ({ '7687/tcp': [{ HostPort: bolt }], '7474/tcp': [{ HostPort: http }] });
  it('refuses when the container exists on other ports; allows the same ports and no container', () => {
    expect(containerPortProblem(b('7691', '7477'), env)).toMatch(/already exists on bolt 7691 and http 7477, and you asked for 7690 and 7476/);
    expect(containerPortProblem(b('7690', '7476'), env)).toBeNull();
    expect(containerPortProblem(null, env)).toBeNull();
    expect(containerPortProblem({}, env)).toBeNull();
  });
});

describe('a new password', () => {
  it('never starts with a dash or an underscore: the image would read it as an option and the container would not start', () => {
    for (let i = 0; i < 3000; i++) {
      const p = newPassword();
      expect(p).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{31}$/);
    }
  });
});

describe('the password file', () => {
  it('is made once: neo4j/<32 url-safe characters>, file 600 in a folder 700, and left alone the second time', () => {
    const dir = join(tmp(), '.secrets');
    const file = join(dir, 'neo4j-auth');
    expect(ensureAuthFile(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const text = readFileSync(file, 'utf8');
    expect(/^neo4j\/[A-Za-z0-9_-]{32}$/.test(text)).toBe(true);
    expect(ensureAuthFile(file)).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(text);
    ensureContainerCopy(file);
    expect(readFileSync(containerCopyPath(file), 'utf8')).toBe(text);
    expect(statSync(containerCopyPath(file)).mode & 0o777).toBe(0o644);
    expect(readAuthFile(file).user).toBe('neo4j');
  });

  it('is refused when it is readable by others, and never named in the message with its content', () => {
    const dir = join(tmp(), '.secrets');
    const file = join(dir, 'neo4j-auth');
    ensureAuthFile(file);
    const password = readAuthFile(file).password;
    chmodSync(file, 0o644);
    let message = '';
    try {
      readAuthFile(file);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('must be private');
    expect(message).not.toContain(password);
  });
});

describe('ports', () => {
  it('accepts ports that are held by its own container, refuses the same ports for another container name', async () => {
    const secrets = tmp();
    await expect(checkPorts(envFor(TEST_CONTAINER, TEST_BOLT, TEST_HTTP, secrets))).resolves.toBeUndefined();
    await expect(checkPorts(envFor(S9, TEST_BOLT, TEST_HTTP, secrets))).rejects.toThrow(new RegExp(`port ${TEST_BOLT} on this computer is held by something that is not the container ${S9}`));
  });

  it('refuses to start when a port is held by another program, starts no container and makes no password file', async () => {
    const holder: Server = createServer();
    // a port the system gives away: a fixed one would be held by the same test in another worktree running at once
    const heldPort = await new Promise<number>((ok) => holder.listen(0, '127.0.0.1', () => ok((holder.address() as { port: number }).port)));
    const secrets = tmp();
    let message = '';
    try {
      await dbUp(envFor(S9, heldPort, TEST_HTTP, secrets), () => undefined);
    } catch (e) {
      message = (e as Error).message;
    } finally {
      await new Promise<void>((ok) => holder.close(() => ok()));
    }
    expect(message).toMatch(new RegExp(`port ${heldPort} on this computer is held by something that is not the container ${S9}`));
    // the refusal comes before anything is made (F-12): no password file was written for a database that does not start
    expect(existsSync(join(secrets, 'dragsilk-neo4j-auth'))).toBe(false);
    const found = await run('docker', ['ps', '-a', '--filter', `name=^/${S9}$`, '-q']);
    expect(found.stdout.trim()).toBe('');
  });

  it('only accepts a container name of the tracker', () => {
    expect(() => parseDbEnv({ DRAGSILK_DB_CONTAINER: 'acme-neo4j' })).toThrow();
    expect(() => parseDbEnv({ DRAGSILK_DB_CONTAINER: 'acme-surrealdb' })).toThrow();
    // no fixed default: the names and ports come from the data home, and differ between two data homes
    const a = parseDbEnv({ DRAGSILK_HOME: '/tmp/dragsilk-home-a' });
    const b = parseDbEnv({ DRAGSILK_HOME: '/tmp/dragsilk-home-b' });
    expect(a.container).toMatch(/^dragsilk-db-[0-9a-f]{6}$/);
    expect(a.project).toBe(a.container);
    expect([a.container, a.boltPort, a.httpPort]).not.toEqual([b.container, b.boltPort, b.httpPort]);
    expect(a.container).not.toBe('dragsilk-neo4j');
    expect(a.boltPort).not.toBe(7690);
    expect(parseDbEnv({ DRAGSILK_HOME: '/tmp/dragsilk-home-a', DRAGSILK_DB_CONTAINER: 'dragsilk-neo4j', DRAGSILK_DB_BOLT_PORT: '7690', DRAGSILK_DB_HTTP_PORT: '7476', DRAGSILK_DB_PROJECT: 'dragsilk' })).toMatchObject({ container: 'dragsilk-neo4j', boltPort: 7690, httpPort: 7476, project: 'dragsilk' });
  });
});

describe('pnpm db:down', () => {
  const down = (env: Record<string, string>) =>
    run('node', [join(import.meta.dirname, '..', 'scripts', 'db-down.ts')], { env: { ...process.env, ...env } }).then(
      (r) => ({ code: 0, out: r.stdout }),
      (e: { code: number; stderr: string }) => ({ code: e.code, out: e.stderr }),
    );
  it('says so when its container is not running, and refuses the name of any other container', async () => {
    const none = await down({ DRAGSILK_DB_CONTAINER: S9 });
    expect(none).toEqual({ code: 0, out: `db:down ${S9} is not running\n` });
    for (const name of ['acme-neo4j', 'acme-surrealdb', 'acme-tool-v1', 'dragsilk-neo4j; rm']) {
      expect((await down({ DRAGSILK_DB_CONTAINER: name })).code, name).not.toBe(0);
    }
    // the throwaway container is untouched
    const up = await run('docker', ['ps', '--filter', `name=^/${TEST_CONTAINER}$`, '-q']);
    expect(up.stdout.trim()).not.toBe('');
  });
});

describe('the throwaway container the setup started with db:up', () => {
  it('is up with the tracker image, ports on 127.0.0.1 only, the password in no environment listing and in no log', async () => {
    const password = testNeo().password;
    const inspect = await run('docker', ['inspect', TEST_CONTAINER, '--format', '{{json .Config.Env}}|{{json .HostConfig.PortBindings}}|{{.Config.Image}}|{{json .HostConfig.Tmpfs}}']);
    const [env, ports, image, tmpfs] = inspect.stdout.trim().split('|');
    expect(env).toContain('NEO4J_AUTH_FILE=/run/secrets/neo4j_auth');
    expect(env).not.toContain(password);
    expect(env).not.toContain('NEO4J_AUTH=');
    expect(image).toBe('neo4j:5-community');
    expect(JSON.parse(ports!)).toEqual({ '7474/tcp': [{ HostIp: '127.0.0.1', HostPort: String(TEST_HTTP) }], '7687/tcp': [{ HostIp: '127.0.0.1', HostPort: String(TEST_BOLT) }] });
    expect(tmpfs).toContain('/data');
    const logs = await run('docker', ['logs', TEST_CONTAINER]);
    expect(logs.stdout + logs.stderr).not.toContain(password);
    // the owner's real container may be up while the tests run: the run must not have started or restarted it (same id and start time as before)
    expect(await realContainerState()).toBe(inject('realContainerBefore'));
  });
});
