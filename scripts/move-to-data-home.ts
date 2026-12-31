// Move an installation's own files out of the code folder into a data home. Copy first, verify, then the owner switches.
//
//   node scripts/move-to-data-home.ts --from <old folder> --to <data home>             plan only: what would be copied
//   node scripts/move-to-data-home.ts --from <old folder> --to <data home> --apply     copy, verify, make the home's git repository
//   node scripts/move-to-data-home.ts --from <old folder> --to <data home> --verify    compare the two again (also after the switch)
//   node scripts/move-to-data-home.ts --from <A> --to <B> --carry [--apply]               what A holds that B lacks: files of data/, legacy/ and
//                                                                                        .secrets/, queued and refused outbox calls, resolved ids
//                                                                                        (review 3, M-1 to M-3); rc 0 only when nothing is left
//                                                                                        and no file differs (the check before any deletion)
//
// It never writes, moves or deletes anything in --from. It never starts or stops a server or a container, and never reads a file's
// text (files are compared by SHA-256 only, nothing is printed from them). Run it with the server STOPPED (it refuses when the
// settings file's port, its lock or its port file answers, or its lock names a live process). Exit codes: 0 done, 1 refused (nothing was copied or the copy is incomplete), 2 the two sides differ.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { syncGitEnv } from '../src/git/env.ts';
import { GIT_PREFIX } from '../src/git/run.ts';
import { HOME_GITIGNORE, HOME_IDENTITY } from '../src/home.ts';
import { defaultHome, homeIdOf, realish, SETTINGS_FILE } from '../src/env.ts';
import { lastServerPort, lockPort, runningServer } from '../src/server/lock.ts';
import { renamed } from '../src/renamed.ts';

/** What belongs to the installation (not to the code). `legacy/` and `seed/` may be absent. */
export const MOVED = [SETTINGS_FILE, '.secrets', 'data', 'export', 'outbox', 'legacy', 'seed'] as const;
/** --carry: the file trees a later step deletes on one side (the outbox is carried line by line). */
const CARRIED = ['data', 'legacy', '.secrets'] as const;
/** Left behind on purpose: a lock and half-written files are not records. */
const SKIP = (rel: string): boolean => rel === join('data', '.lock') || rel.startsWith(join('data', '.lock') + sep) || /(^|\/)\.[^/]*\.tmp$/.test(rel) || rel.endsWith('.part');
const MARKER = '.moved-from.json';
// N-13: the data home's own ignore rules, the same text the server writes into a new data home
const GITIGNORE = HOME_GITIGNORE;

/**
 * Review 4: an installation of the code from before the rename keeps its files under the OLD names (`renamed.json` of this code folder: the
 * settings file, the two password files). Such a side is "old-named": it holds the old settings file and not the new one. The move copies
 * them into the data home under the NEW names (a new data home is never old-named), and --verify and --carry compare a file with its mapped
 * name, so a way back puts the password files back under the names the old code opens. Without renamed.json nothing is mapped.
 */
const oldNamed = (side: string): boolean => {
  const r = renamed();
  if (r === null || existsSync(join(side, SETTINGS_FILE))) return false;
  if (existsSync(join(side, r.settings_file))) return true;
  // the code folder after the merge of step 5: its settings file left with the merge, its old password files stay until step 10 (walk, bug 1)
  return r.secret_files.some((f) => existsSync(join(side, '.secrets', f.old)) && !existsSync(join(side, '.secrets', f.new)));
};
/** The old and new name of each mapped file, as paths relative to an installation folder. */
const namePairs = (): [string, string][] => {
  const r = renamed();
  if (r === null) return [];
  const pairs: [string, string][] = [[r.settings_file, SETTINGS_FILE]];
  for (const f of r.secret_files) pairs.push([join('.secrets', f.old), join('.secrets', f.new)]);
  return pairs;
};
/** A relative path of one side as the other side names it (old-named to new-named, or back); anything else unchanged. */
function mapRel(rel: string, fromOld: boolean, toOld: boolean): string {
  if (fromOld === toOld) return rel;
  for (const [o, n] of namePairs()) {
    if (fromOld && rel === o) return n;
    if (!fromOld && rel === n) return o;
  }
  return rel;
}
/** The settings file's name in that side. */
const settingsOf = (side: string): string => (oldNamed(side) ? renamed()!.settings_file : SETTINGS_FILE);

/** Every file, link and folder below `root` (relative paths, sorted), without what SKIP leaves out. */
export function listTree(root: string, prefix = ''): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const rel = relative(root, abs);
      if (SKIP(join(prefix, rel))) continue;
      out.push(rel);
      if (lstatSync(abs).isDirectory()) walk(abs);
    }
  };
  if (existsSync(root) && lstatSync(root).isDirectory()) walk(root);
  return out;
}

/** SHA-256 of a file read in 1 MiB pieces (run archives can be gigabytes). */
function sha(file: string): string {
  const h = createHash('sha256');
  const fd = openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1 << 20);
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}

/**
 * What differs between `from/<entry>` and `to/<entry>` for every entry both sides may have: missing, extra, changed, mode. A file of an old-named
 * side is compared with its mapped name on the other side (the settings file, the password files).
 */
export function compare(from: string, to: string): string[] {
  const problems: string[] = [];
  const fo = oldNamed(from);
  const tn = oldNamed(to);
  const there = (rel: string): string => mapRel(rel, fo, tn);
  for (const entry of MOVED) {
    const ea = entry === SETTINGS_FILE ? settingsOf(from) : entry;
    const eb = entry === SETTINGS_FILE ? settingsOf(to) : entry;
    const a = join(from, ea);
    const b = join(to, eb);
    if (!existsSync(a) && !existsSync(b)) continue;
    if (!existsSync(b)) {
      problems.push(`${eb}: missing in the data home`);
      continue;
    }
    if (!existsSync(a)) {
      problems.push(`${eb}: only in the data home (new since the copy: expected after the switch)`);
      continue;
    }
    const sa = lstatSync(a);
    if (sa.isDirectory() !== lstatSync(b).isDirectory()) {
      problems.push(`${eb}: a file on one side and a folder on the other`);
      continue;
    }
    const listA = sa.isDirectory() ? [ea, ...listTree(a, ea).map((r) => join(ea, r))] : [ea];
    const listB = sa.isDirectory() ? [eb, ...listTree(b, eb).map((r) => join(eb, r))] : [eb];
    const setB = new Set(listB);
    const mappedA = new Set(listA.map((r) => (sa.isDirectory() ? there(r) : eb)));
    for (const r of listA) if (!setB.has(sa.isDirectory() ? there(r) : eb)) problems.push(`${sa.isDirectory() ? there(r) : eb}: missing in the data home`);
    for (const r of listB) if (!mappedA.has(r)) problems.push(`${r}: only in the data home`);
    for (const r of listA) {
      const rb = sa.isDirectory() ? there(r) : eb;
      if (!setB.has(rb)) continue;
      const fa = join(from, r);
      const fb = join(to, rb);
      const la = lstatSync(fa);
      const lb = lstatSync(fb);
      if (la.isSymbolicLink() || lb.isSymbolicLink()) {
        if (!(la.isSymbolicLink() && lb.isSymbolicLink() && readlinkSync(fa) === readlinkSync(fb))) problems.push(`${rb}: link differs`);
        continue;
      }
      if (la.isDirectory() !== lb.isDirectory()) problems.push(`${rb}: file/folder differs`);
      else if (la.isFile()) {
        // an outbox file of the copy names the data home in each line the old code saved without one (stampOutbox): the same calls
        const outboxFile = /^outbox\/[^/]+\.jsonl$/.test(rb);
        if (outboxFile ? !sameCalls(fa, fb, homeIdOf(to)) : la.size !== lb.size || sha(fa) !== sha(fb)) problems.push(`${rb}: content differs`);
        if ((la.mode & 0o777) !== (lb.mode & 0o777)) problems.push(`${rb}: mode ${(la.mode & 0o777).toString(8)} became ${(lb.mode & 0o777).toString(8)}`);
      }
    }
  }
  return problems;
}

/** The lines of an outbox file with the data home `id` taken out of them (the copy's stamp), one JSON text per line. */
function callsOf(f: string, id: string): string[] {
  return readFileSync(f, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => {
    try {
      const o = JSON.parse(l) as Record<string, unknown>;
      if (o !== null && typeof o === 'object' && o['home'] === id) delete o['home'];
      return JSON.stringify(o);
    } catch {
      return l;
    }
  });
}
const sameCalls = (a: string, b: string, id: string): boolean => JSON.stringify(callsOf(a, id)) === JSON.stringify(callsOf(b, id));

/** A call the old code saved names no data home (the replay sets such a line aside): the one it is copied or carried into is written into it. */
function stampLine(text: string, id: string): string {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    if (o === null || typeof o !== 'object' || Array.isArray(o) || typeof o['home'] === 'string') return text;
    return JSON.stringify({ ...o, home: id });
  } catch {
    return text;
  }
}

/** --apply: the outbox files of the copy name the data home in every line (the source is not changed). */
function stampOutbox(to: string): void {
  const id = homeIdOf(to);
  for (const name of ['calls.jsonl', 'refused.jsonl']) {
    const f = join(to, 'outbox', name);
    if (!existsSync(f)) continue;
    const mode = statSync(f).mode & 0o777;
    const text = readFileSync(f, 'utf8');
    const out = text.split('\n').map((l) => (l.trim() === '' ? l : stampLine(l, id))).join('\n');
    if (out === text) continue;
    writeFileSync(`${f}.part`, out, { mode });
    renameSync(`${f}.part`, f);
  }
}

/**
 * Review 4: a server of this folder runs, also on a port its settings do not name (DRAGSILK_PORT, or the next free one): its lock names a live
 * process, or its lock or port file names a port that answers. The settings port is checked too. A refusal line, or null.
 */
async function serverOf(side: string): Promise<string | null> {
  const running = runningServer(side);
  if (running) return `a server of ${side} runs (pid ${running.pid}${running.port ? `, port ${running.port}` : ', starting'})`;
  const ports = new Set<number>();
  for (const p of [lockPort(side), lastServerPort(side)]) if (p !== null) ports.add(p);
  const cfg = join(side, SETTINGS_FILE);
  if (existsSync(cfg)) ports.add(Number((JSON.parse(readFileSync(cfg, 'utf8')) as { port?: number }).port ?? 4600));
  for (const port of ports) if (await portAnswers(port)) return `a server of ${side} answers on 127.0.0.1:${port}`;
  return null;
}

/**
 * F-9: the processes whose working folder is the old folder (`pnpm start` runs the server there). The port in the settings file is not enough: a
 * server that found 4600 taken listens on 4601 or later. `lsof` is on every Mac; where it is missing, the port check below still runs.
 */
function programsIn(folder: string): number[] {
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-F', 'pn', '-c', 'node'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const pids: number[] = [];
    let pid = 0;
    for (const line of out.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('n') && real(line.slice(1)) === folder && pid !== process.pid) pids.push(pid);
    }
    return pids;
  } catch {
    return []; // no lsof, or no node process at all (lsof exits 1)
  }
}

function portAnswers(port: number): Promise<boolean> {
  return new Promise((done) => {
    const s = createConnection({ host: '127.0.0.1', port });
    s.once('connect', () => (s.destroy(), done(true)));
    s.once('error', () => done(false));
    s.setTimeout(2000, () => (s.destroy(), done(false)));
  });
}

const inside = (child: string, dir: string): boolean => child === dir || child.startsWith(dir.endsWith(sep) ? dir : dir + sep);
export const real = (p: string): string => {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return resolve(p);
      rest.push(cur.slice(up.length + 1));
      cur = up;
    }
  }
};

/** git in the new data home: no global or system settings, no hooks (the S10 prefix of the export commit). */
function safeGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', [...GIT_PREFIX, '-c', 'commit.gpgsign=false', ...args], { cwd, env: syncGitEnv(), encoding: 'utf8', timeout: 120_000 }).trim();
}

function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', timeout: 120_000 }).trim();
}

const jsonLines = (f: string): { key: string; text: string }[] =>
  existsSync(f)
    ? readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '')
        .map((text) => {
          try {
            return { key: String((JSON.parse(text) as { clientKey?: unknown }).clientKey ?? text), text };
          } catch {
            return { key: text, text };
          }
        })
    : [];
const jsonMap = (f: string): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/**
 * --carry (review 3, M-1 to M-3): copy what `from` holds that `to` lacks, so that no step of the move ever leaves the only copy of something
 * behind: data files missing in `to` (never one that exists there: a file that differs is listed, not overwritten), outbox calls (by their
 * clientKey) waiting or refused in `from` and not in `to`, and resolved ids and agents `to` does not know. Never writes in `from`, never deletes.
 * Without --apply it only lists (rc 0 when there is nothing to carry: everything of `from` has its second copy in `to`; rc 2 otherwise).
 * Both servers must be stopped (the outbox files are written without their lock).
 */
async function carry(from: string, to: string, apply: boolean, say: (s: string) => void): Promise<number> {
  // the outbox files are written without their lock: both servers must be stopped for --apply (a plan only reads)
  for (const side of apply ? [from, to] : []) {
    const running = await serverOf(side);
    if (running) return (process.stderr.write(`move: ${running}. Stop the tracker server first; nothing was carried.\n`), 1);
  }
  // every file tree a later step deletes on one side: data/, legacy/ and .secrets/ (its files are compared by hash, never read out)
  const files: { a: string; b: string }[] = [];
  const differs: string[] = [];
  const fo = oldNamed(from);
  const tn = oldNamed(to);
  const taken = new Set<string>();
  for (const tree of CARRIED) {
    for (const r of listTree(join(from, tree), tree)) {
      const rel = join(tree, r);
      const a = join(from, rel);
      if (!lstatSync(a).isFile()) continue;
      // a password file of an old-named side is the same file as the other side's under its mapped name (review 4)
      const relB = mapRel(rel, fo, tn);
      // two files of `from` for one name of `to` (both names in a data home): one is carried, the other is never copied over it (walk, bug 2)
      if (taken.has(relB)) continue;
      taken.add(relB);
      const b = join(to, relB);
      if (!existsSync(b)) files.push({ a: rel, b: relB });
      else if (!lstatSync(b).isFile() || lstatSync(a).size !== lstatSync(b).size || sha(a) !== sha(b)) differs.push(relB);
    }
  }
  // a call has its second copy in `to` when `to` holds it (waiting or refused), sent it (sent.jsonl, written by the new code's replay), or got
  // it by an earlier carry (carried.jsonl: the old code that sends it there keeps no sent.jsonl)
  const known = new Set(['calls.jsonl', 'refused.jsonl', 'sent.jsonl', 'carried.jsonl'].flatMap((n) => jsonLines(join(to, 'outbox', n)).map((l) => l.key)));
  const box = (name: string): { add: { key: string; text: string }[]; f: string } => ({
    add: jsonLines(join(from, 'outbox', name)).filter((l) => !known.has(l.key)),
    f: join(to, 'outbox', name),
  });
  const calls = box('calls.jsonl');
  const refused = box('refused.jsonl');
  const maps = ['resolved.json', 'agents.json'].map((name) => {
    const mine = jsonMap(join(to, 'outbox', name));
    const theirs = jsonMap(join(from, 'outbox', name));
    const add = Object.fromEntries(Object.entries(theirs).filter(([k]) => !(k in mine)));
    return { name, mine, add };
  });
  const ids = maps.reduce((n, m) => n + Object.keys(m.add).length, 0);
  say(`carry from ${from}\n      to   ${to}`);
  for (const r of files) say(`  ${r.a === r.b ? r.a : `${r.a} (as ${r.b})`}`);
  for (const d of differs) say(`  ${d}: differs on the two sides; NOT overwritten (both are kept: decide by hand which one is right)`);
  say(`  ${files.length} file(s), ${calls.add.length} queued call(s), ${refused.add.length} refused call(s), ${ids} resolved id(s) or agent(s) to carry; ${differs.length} file(s) differ`);
  const nothing = files.length + calls.add.length + refused.add.length + ids === 0;
  if (nothing && differs.length === 0) {
    say(`nothing to carry: every file (data/, legacy/, .secrets/) and outbox call of ${from} is also in ${to}`);
    return 0;
  }
  // a file that differs is never a second copy: the check before a deletion fails until it is decided by hand
  if (nothing) {
    say(`nothing to carry, but ${differs.length} file(s) differ: ${from} is NOT fully copied in ${to}; delete nothing there before deciding them`);
    return 2;
  }
  if (!apply) {
    say('plan only: nothing was written. Add --apply to carry.');
    return 2;
  }
  for (const r of files) {
    mkdirSync(dirname(join(to, r.b)), { recursive: true, mode: 0o700 });
    cpSync(join(from, r.a), join(to, r.b), { preserveTimestamps: true, errorOnExist: true, force: false });
    chmodSync(join(to, r.b), lstatSync(join(from, r.a)).mode & 0o777);
  }
  const append = (f: string, lines: string[]): void => {
    if (lines.length === 0) return;
    mkdirSync(dirname(f), { recursive: true });
    const old = existsSync(f) ? readFileSync(f, 'utf8') : '';
    writeFileSync(f, `${old}${old === '' || old.endsWith('\n') ? '' : '\n'}${lines.join('\n')}\n`);
  };
  // review 4: a call the old code saved names no data home; the carry says it is `to`'s (a call that names one keeps it)
  for (const b of [calls, refused]) append(b.f, b.add.map((l) => stampLine(l.text, homeIdOf(to))));
  append(join(to, 'outbox', 'carried.jsonl'), [...calls.add, ...refused.add].map((l) => JSON.stringify({ clientKey: l.key, at: new Date().toISOString(), from })));
  for (const m of maps) if (Object.keys(m.add).length > 0) writeFileSync(join(to, 'outbox', m.name), `${JSON.stringify({ ...m.mine, ...m.add }, null, 2)}\n`);
  say(`carried: ${files.length} file(s), ${calls.add.length} queued call(s), ${refused.add.length} refused call(s), ${ids} resolved id(s) or agent(s); nothing was changed in ${from}`);
  if (differs.length > 0) {
    say(`but ${differs.length} file(s) differ and were not carried: decide them by hand before deleting anything in ${from}`);
    return 2;
  }
  return 0;
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { from: { type: 'string' }, to: { type: 'string' }, apply: { type: 'boolean' }, verify: { type: 'boolean' }, carry: { type: 'boolean' } }, strict: true });
  if (!values.from || !values.to) {
    process.stderr.write('usage: node scripts/move-to-data-home.ts --from <old folder> --to <data home> [--apply | --verify | --carry [--apply]]\n');
    return 1;
  }
  const from = real(values.from);
  const to = real(values.to);
  const say = (s: string): void => void process.stdout.write(`${s}\n`);
  if (!existsSync(from) || !statSync(from).isDirectory()) return (process.stderr.write(`move: ${from} is not a folder\n`), 1);
  if (inside(to, from) || inside(from, to)) return (process.stderr.write(`move: the data home and the old folder must be separate folders (${to} / ${from})\n`), 1);

  if (values.carry) return carry(from, to, values.apply === true, say);

  if (values.verify) {
    const problems = compare(from, to);
    for (const p of problems) say(`  ${p}`);
    say(problems.length === 0 ? 'verify: the data home holds exactly what the old folder holds' : `verify: ${problems.length} difference(s)`);
    return problems.length === 0 ? 0 : 2;
  }

  // ---- refusals, before anything is written ----
  // the settings file of an installation of the code before the rename has its old name (renamed.json): it is copied under the new one
  const fromOld = oldNamed(from);
  const fromSettings = settingsOf(from);
  const present = MOVED.filter((e) => existsSync(join(from, e === SETTINGS_FILE ? fromSettings : e)));
  if (!present.includes(SETTINGS_FILE)) return (process.stderr.write(`move: ${join(from, SETTINGS_FILE)} is not there: this is not an installation folder\n`), 1);
  const port = Number((JSON.parse(readFileSync(join(from, fromSettings), 'utf8')) as { port?: number }).port ?? 4600);
  const inFolder = programsIn(from);
  if (inFolder.length > 0) return (process.stderr.write(`move: a program runs in ${from} (pid ${inFolder.join(', ')}; the tracker server is started there). Stop it first (the copy must not change while it is made).\n`), 1);
  if (await portAnswers(port)) return (process.stderr.write(`move: something answers on 127.0.0.1:${port}. Stop the tracker server first (the copy must not change while it is made).\n`), 1);
  if (existsSync(to) && readdirSync(to).length > 0) return (process.stderr.write(`move: ${to} is not empty. If an earlier --apply stopped half way, delete ${to} and run again; otherwise use a new folder, or --verify to compare.\n`), 1);

  say(`from ${from}\nto   ${to}`);
  // what is in the old folder, is not code, and is NOT copied: the owner decides (backups/, other ignored or untracked top-level entries)
  try {
    const left = git(from, 'status', '--ignored', '--porcelain', '--untracked-files=normal')
      .split('\n')
      .map((l) => l.slice(3).replace(/\/.*$/, '/').replace(/^"|"$/g, ''))
      .filter((n) => n && !(MOVED as readonly string[]).includes(n.replace(/\/$/, '')) && n !== 'node_modules/' && n !== 'web/');
    const uniq = [...new Set(left)];
    if (uniq.length) say(`NOT copied (untracked or ignored in the old folder, not part of the move): ${uniq.join(' ')}`);
  } catch {
    say('(the old folder is not a git repository: untracked entries were not listed)');
  }
  for (const e of present) {
    const src = e === SETTINGS_FILE ? fromSettings : e;
    say(`  ${src}  (${lstatSync(join(from, src)).isFile() ? 1 : listTree(join(from, src), src).filter((r) => lstatSync(join(from, src, r)).isFile()).length} files)${src !== e ? `: ${src} becomes ${e} in the data home (the product was renamed)` : ''}`);
  }
  if (fromOld) for (const [o, n] of namePairs().slice(1)) if (existsSync(join(from, o)) && !existsSync(join(from, n))) say(`  ${o} becomes ${n} in the data home (same file, never opened)`);
  if (!values.apply) {
    say('plan only: nothing was written. Add --apply to copy.');
    return 0;
  }

  // ---- copy (the source is only read) ----
  mkdirSync(to, { recursive: true, mode: 0o700 });
  try {
    for (const e of present) {
      const src = e === SETTINGS_FILE ? fromSettings : e;
      cpSync(join(from, src), join(to, e), { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false, filter: (p) => !SKIP(relative(from, p)) });
    }
    // the password files of an old-named installation take their new names in the data home (the old code keeps opening its own in --from)
    if (fromOld) for (const [o, n] of namePairs().slice(1)) if (existsSync(join(to, o)) && !existsSync(join(to, n))) renameSync(join(to, o), join(to, n));
  } catch (e) {
    // F-10: a copy that stopped half way: nothing was changed in the old folder
    process.stderr.write(`move: the copy stopped (${e instanceof Error ? e.message : String(e)}). Nothing was changed in ${from}; delete ${to} and run again.\n`);
    return 2;
  }
  for (const e of ['.secrets']) if (existsSync(join(to, e))) chmodSync(join(to, e), statSync(join(from, e)).mode & 0o777);
  stampOutbox(to);
  const problems = compare(from, to);
  if (problems.length > 0) {
    for (const p of problems) process.stderr.write(`  ${p}\n`);
    process.stderr.write(`move: the copy does not equal the original (${problems.length} difference(s)). Nothing was changed in ${from}; delete ${to} and try again.\n`);
    return 2;
  }
  say('copy verified: every file has the same content and mode on both sides');

  // ---- the data home's own git repository holds the export ----
  // F-8: like the export commit (S10), git runs without the user's global or system settings (hooks, signing, templates) and with a fixed
  // identity, so a global pre-commit hook or gpg signing cannot leave a verified copy without its commit; a failed commit is a warning only
  writeFileSync(join(to, '.gitignore'), GITIGNORE);
  safeGit(to, 'init', '-q');
  for (const [k, v] of [['user.name', HOME_IDENTITY.name], ['user.email', HOME_IDENTITY.email]] as const) safeGit(to, 'config', '--local', k, v);
  if (existsSync(join(to, 'export', 'graph.jsonl'))) {
    const { commitExport } = await import('../src/server/jobs.ts');
    try {
      await commitExport(to, 'records: graph export carried over from the old folder (its history stays in that repository)', { identity: HOME_IDENTITY });
      say(`the data home's git repository holds the export (1 commit); the old history stays in ${from}'s repository`);
    } catch (e) {
      say(`warning: the export was copied and verified but not committed (${e instanceof Error ? e.message : String(e)}); the server commits it at its next export`);
    }
  }
  writeFileSync(join(to, MARKER), JSON.stringify({ from, at: new Date().toISOString(), entries: present }, null, 2) + '\n');

  say('');
  say('Next, by hand (docs/move-to-data-home.md has every step, its check and its way back):');
  // N-13: only a data home that is not the default one needs DRAGSILK_HOME
  const named = realish(to) !== realish(defaultHome());
  if (!named) say(`  1. ${to} is the default data home: nothing to set. Run the code that has the data home`);
  else say(`  1. give DRAGSILK_HOME=${to} to every command of this installation (a shell function for track and for pnpm in the code folder, and the launcher's environment; a global export would reach every other checkout too), and run the code that has the data home`);
  say('     if the installation already has a database container (made before data homes), say once that it is this data home\'s: pnpm db:adopt --container <its name> (no DRAGSILK_DB_* variable is needed or wanted)');
  say(`  2. carry what the old folder queued since this copy (a track call while the server was stopped): node scripts/move-to-data-home.ts --from ${from} --to ${to} --carry --apply; then start the server; run \`dragsilk verify\` and \`dragsilk doctor\`; the counts must equal the ones taken before the move, plus the calls it sends`);
  say(`  3. the old files in ${from} are untouched: keep them until step 2 is clean. Going back: stop the server${named ? ', remove DRAGSILK_HOME from those functions and the launcher (the old code finds its files in the code folder)' : ''}, and start the old code in ${from} (docs/move-to-data-home.md, "Going back")`);
  return 0;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      process.stderr.write(`move: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(1);
    },
  );
}
