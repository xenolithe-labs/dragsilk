// The small findings of the review (F-9 to F-12) that are a few lines each: one server per data home, nothing made before a refusal, the
// move's "server running" guard looks at the real server.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../src/env.ts';
import { ensureHome } from '../src/home.ts';
import { lockHome, processStart, runningServer } from '../src/server/lock.ts';

const made: string[] = [];
const kids: ChildProcess[] = [];
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-homes-minor-'));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const k of kids) k.kill('SIGKILL');
  made.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

describe('F-12, N-11, N-12: one server per data home', () => {
  const lockOf = (home: string): string => join(home, '.server.lock');
  it('a live holder (same pid AND same start time) is refused, naming the lock file; a dead holder\'s lock is taken over', async () => {
    const home = scratch();
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    kids.push(holder);
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(lockOf(home), JSON.stringify({ pid: holder.pid, port: 4604, started: processStart(holder.pid!) }));
    expect(runningServer(home)).toEqual({ pid: holder.pid, port: 4604 });
    expect(() => lockHome(home)).toThrow(`a server of this data home (${home}) already runs: pid ${holder.pid} on port 4604. Stop it first; two servers on one data home would both write its files. (The lock is ${lockOf(home)}; it is taken over by itself once that process has ended.)`);
    holder.kill('SIGKILL');
    await new Promise((r) => holder.once('exit', r));
    const lock = lockHome(home);
    lock.setPort(4607);
    expect(JSON.parse(readFileSync(lockOf(home), 'utf8'))).toMatchObject({ pid: process.pid, port: 4607 });
    expect(runningServer(home)).toBeNull(); // its own lock is not "another server"
    lock.release();
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it('N-12: a lock whose pid now belongs to another program (pid 1, or a live process started at another time) is taken over', async () => {
    const home = scratch();
    writeFileSync(lockOf(home), JSON.stringify({ pid: 1, port: 4608 }));
    expect(runningServer(home)).toBeNull();
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    kids.push(other);
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(lockOf(home), JSON.stringify({ pid: other.pid, port: 4608, started: 'Mon Jan  1 00:00:00 2001' }));
    expect(runningServer(home)).toBeNull();
    const lock = lockHome(home);
    expect(JSON.parse(readFileSync(lockOf(home), 'utf8'))).toMatchObject({ pid: process.pid });
    lock.release();
  });

  it('N-11: the lock is taken atomically: of five processes that try at once, exactly one holds it', async () => {
    const home = scratch();
    writeFileSync(lockOf(home), JSON.stringify({ pid: 1, port: 4608 })); // a stale lock all five see
    const code = `import { lockHome } from ${JSON.stringify(join(repoRoot, 'src', 'server', 'lock.ts'))};
      try { lockHome(process.argv[1]); console.log('got'); setTimeout(() => {}, 60000); } catch (e) { console.log('refused'); }`;
    // a holder keeps running until the test ends (killed in afterAll): on a loaded machine a start may come seconds after another, and a holder
    // that had ended by then would leave a stale lock that the later start takes over, rightly
    const runs = Array.from({ length: 5 }, () =>
      new Promise<string>((ok) => {
        const c = spawn(process.execPath, ['--input-type=module', '-e', code, home], { stdio: ['ignore', 'pipe', 'ignore'] });
        kids.push(c);
        let out = '';
        c.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          if (out.includes('\n')) ok(out.trim());
        });
        c.on('exit', () => ok(out.trim()));
      }),
    );
    const said = await Promise.all(runs);
    expect(said.filter((x) => x === 'got')).toHaveLength(1);
    expect(said.filter((x) => x === 'refused')).toHaveLength(4);
  });

  it('N-11: the server takes the lock before it starts any job (lockHome comes before startServer in the real entry)', () => {
    const text = readFileSync(join(repoRoot, 'src', 'server', 'server.ts'), 'utf8');
    const main = text.slice(text.indexOf('if (import.meta.main)'));
    expect(main.indexOf('lockHome(')).toBeGreaterThan(0);
    expect(main.indexOf('lockHome(')).toBeLessThan(main.indexOf('await startServer('));
  });
});

describe('F-11: nothing is made before the refusals', () => {
  it('a data home inside the code checkout is refused before the folder or a settings file is made', () => {
    const home = join(repoRoot, 'dragsilk-homes-minor-probe');
    try {
      expect(() => ensureHome({ homeDir: home, configPath: join(home, 'dragsilk.config.json'), configExplicit: false, homeExplicit: true })).toThrow(/is inside the code checkout .* Choose a folder outside it/);
      expect(existsSync(home)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('F-9: the move refuses while the old installation\'s server runs, whatever port it found', () => {
  it('a process started in the old folder (as pnpm start is) is seen; the settings file port alone is not trusted', async () => {
    const from = scratch();
    mkdirSync(join(from, 'export'));
    writeFileSync(join(from, 'dragsilk.config.json'), '{"port": 4699}\n'); // nothing listens there: the old check passed
    const server = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: from, stdio: 'ignore' });
    kids.push(server);
    await new Promise((r) => setTimeout(r, 300));
    const to = join(scratch(), 'home');
    const r = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'move-to-data-home.ts'), '--from', from, '--to', to, '--apply'], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`move: a program runs in ${realpathSync(from)} (pid ${server.pid}`);
    expect(existsSync(to)).toBe(false);
    server.kill('SIGKILL');
  });
});
