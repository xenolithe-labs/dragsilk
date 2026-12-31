// The database side of two data homes on one machine (review F-2, F-3, F-4): the server, `project:init` and `sample:*` dial the bolt port db:up
// starts the container on; a compose project of another container is never used; an unlabelled container is used only when this data home
// adopted it (record in the data home, checked by the container's id); a container that reads its password from another folder is named.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { containerOwnerProblem, dbNamesFor, parseDbEnv, projectProblem, secretMountProblem } from '../scripts/dbenv.ts';
import { dbDefaultsOf, parseEnv } from '../src/env.ts';
import { writeDbRecord } from '../src/db/record.ts';

const made: string[] = [];
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-homes-db-'));
  made.push(d);
  return d;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const ID = 'a'.repeat(64);
const adopted = (home: string): void =>
  writeDbRecord(home, { container: 'dragsilk-neo4j', project: 'dragsilk', bolt_port: 7690, http_port: 7476, container_id: ID, adopted_at: '2026-12-30T00:00:00Z' });

describe('F-2: the server and the scripts dial the port db:up starts the database on', () => {
  it('DRAGSILK_DB_BOLT_PORT and the derived port: parseEnv (server, project:init, sample) agrees with parseDbEnv (db:up)', () => {
    const home = scratch();
    for (const extra of [{}, { DRAGSILK_DB_BOLT_PORT: '28103' }, { DRAGSILK_DB_CONTAINER: 'dragsilk-test-x' }]) {
      const raw = { DRAGSILK_HOME: home, ...extra };
      expect(parseEnv(raw).neo4jUri).toBe(`bolt://127.0.0.1:${parseDbEnv(raw).boltPort}`);
    }
    expect(parseEnv({ DRAGSILK_HOME: home, DRAGSILK_DB_BOLT_PORT: '28103' }).neo4jUri).toBe('bolt://127.0.0.1:28103');
    expect(parseEnv({ DRAGSILK_HOME: home }).neo4jUri).not.toBe('bolt://127.0.0.1:7690');
    expect(parseEnv({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: 'bolt://127.0.0.1:28999', DRAGSILK_DB_BOLT_PORT: '28103' }).neo4jUri).toBe('bolt://127.0.0.1:28999');
  });
  it('a bad DRAGSILK_DB_BOLT_PORT is refused by the server too, never dialled', () => {
    expect(() => parseEnv({ DRAGSILK_HOME: scratch(), DRAGSILK_DB_BOLT_PORT: '80' })).toThrow();
    expect(() => parseEnv({ DRAGSILK_HOME: scratch(), DRAGSILK_DB_BOLT_PORT: '7690; x' })).toThrow();
  });
  it('the server, project:init and sample:* take the database address from parseEnv, nothing else', async () => {
    const { readFileSync } = await import('node:fs');
    const root = join(import.meta.dirname, '..');
    for (const f of ['src/server/server.ts', 'scripts/project-init.ts', 'scripts/sample.ts']) {
      const text = readFileSync(join(root, f), 'utf8');
      expect(text, f).toContain('env.neo4jUri');
      expect(text, f).not.toMatch(/bolt:\/\/127\.0\.0\.1:\d/);
    }
  });
});

describe('F-3: the adoption record of a data home: names and ports without any DRAGSILK_DB_* variable', () => {
  it('the record gives the container, project and ports to db:up and the port to the server; another container named explicitly is refused (round 2, N-1)', () => {
    const home = scratch();
    adopted(home);
    expect(parseEnv({ DRAGSILK_HOME: home }).neo4jUri).toBe('bolt://127.0.0.1:7690');
    expect(parseDbEnv({ DRAGSILK_HOME: home })).toMatchObject({ container: 'dragsilk-neo4j', project: 'dragsilk', boltPort: 7690, httpPort: 7476, adoptedId: ID });
    const other = { DRAGSILK_HOME: home, DRAGSILK_DB_CONTAINER: 'dragsilk-test-x' };
    expect(() => parseDbEnv(other)).toThrow(/this data home's database is dragsilk-neo4j \(bolt 7690\); you named dragsilk-test-x/);
    expect(() => parseEnv(other)).toThrow(/Set your own DRAGSILK_HOME/);
  });
  it('without a record a data home that is not the default gets its own names, the same scheme as its ports', () => {
    const home = scratch();
    const link = join(scratch(), 'link');
    symlinkSync(home, link);
    expect(dbNamesFor(home)).toEqual({ container: dbDefaultsOf(home).container, project: dbDefaultsOf(home).container });
    expect(dbNamesFor(link)).toEqual(dbNamesFor(home));
    expect(parseDbEnv({ DRAGSILK_HOME: home }).adoptedId).toBeNull();
  });
  it('DRAGSILK_ADOPT_CONTAINER is refused with the way that replaced it', () => {
    expect(() => parseDbEnv({ DRAGSILK_HOME: scratch(), DRAGSILK_ADOPT_CONTAINER: '1' })).toThrow(/pnpm db:adopt --container/);
  });
});

describe('F-3: a compose project or a container of another data home is never used', () => {
  const env = { container: 'dragsilk-a', project: 'dragsilk-a' };
  it('the project holds another container: refused, whatever its name', () => {
    expect(projectProblem(['dragsilk-b'], null, env)).toMatch(/the compose project dragsilk-a already holds the container dragsilk-b.*Nothing was touched/);
    expect(projectProblem(['dragsilk-a', 'dragsilk-b'], null, env)).not.toBeNull();
    expect(projectProblem([], null, env)).toBeNull();
    expect(projectProblem(['dragsilk-a'], { labels: { 'com.docker.compose.project': 'dragsilk-a' } }, env)).toBeNull();
  });
  it('the container sits in another compose project: refused', () => {
    expect(projectProblem([], { labels: { 'com.docker.compose.project': 'dragsilk' } }, env)).toMatch(/belongs to the compose project dragsilk, not dragsilk-a/);
  });
  it('labels: own home (also by a symlink spelling) allowed, another home refused, none refused unless adopted with the same id', () => {
    const home = scratch();
    const link = join(scratch(), 'l');
    symlinkSync(home, link);
    const e = { container: 'dragsilk-neo4j', homeDir: home, adoptedId: null };
    expect(containerOwnerProblem(null, e)).toBeNull();
    expect(containerOwnerProblem({ id: ID, labels: { 'dragsilk.data-home': link } }, e)).toBeNull();
    expect(containerOwnerProblem({ id: ID, labels: { 'dragsilk.data-home': scratch() } }, e)).toMatch(/belongs to another data home/);
    expect(containerOwnerProblem({ id: ID, labels: {} }, e)).toMatch(/no dragsilk.data-home label.*pnpm db:adopt --container dragsilk-neo4j/);
    expect(containerOwnerProblem({ id: ID, labels: { 'dragsilk.data-home': '' } }, { ...e, adoptedId: ID })).toBeNull();
    expect(containerOwnerProblem({ id: 'b'.repeat(64), labels: {} }, { ...e, adoptedId: ID })).toMatch(/not the one this data home adopted/);
    // adoption never covers a container of another data home
    expect(containerOwnerProblem({ id: ID, labels: { 'dragsilk.data-home': scratch() } }, { ...e, adoptedId: ID })).toMatch(/another data home/);
  });
  it('the data-home document tells nobody to export a shared project name', async () => {
    const { readFileSync } = await import('node:fs');
    const doc = readFileSync(join(import.meta.dirname, '..', 'docs', 'move-to-data-home.md'), 'utf8');
    expect(doc).not.toMatch(/DRAGSILK_DB_PROJECT=dragsilk\b/);
    expect(doc).toContain('pnpm db:adopt --container');
  });
});

describe('F-4: a container that reads its password file from another folder', () => {
  const home = scratch();
  const old = scratch();
  mkdirSync(join(old, '.secrets'));
  const oldFile = join(old, '.secrets', 'dragsilk-neo4j-auth.container');
  const env = { container: 'dragsilk-neo4j', secretsDir: join(home, '.secrets') };
  const mounts = (src: string) => ({ mounts: [{ Type: 'bind', Source: src, Destination: '/run/secrets/neo4j_auth' }] });
  it('its own data home: nothing to say', () => {
    expect(secretMountProblem(mounts(join(home, '.secrets', 'dragsilk-neo4j-auth.container')), env)).toBeNull();
  });
  it('the old folder, still there: a note that names --recreate; gone: the reason it cannot start, and the same way out', () => {
    writeFileSync(oldFile, 'x');
    const still = secretMountProblem(mounts(oldFile), env)!;
    expect(still.gone).toBe(false);
    expect(still.text).toMatch(new RegExp(`still reads its password file from ${oldFile}.*pnpm db:up --recreate`));
    rmSync(oldFile);
    const gone = secretMountProblem(mounts(oldFile), env)!;
    expect(gone.gone).toBe(true);
    // R3-9: --recreate cannot help a container that can neither start nor be proven: the one way on is to put the file back
    expect(gone.text).toMatch(/which is gone, so it cannot start and its password cannot be checked\. Nothing was touched\. The one way on: put that file back/);
  });
});
