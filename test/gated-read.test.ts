// The one gated read (src/git/gated-read.ts): path rules, deny list, tree entry, read by object id, size cap, NUL, secret net.
// Scratch git repositories made here; no real repository. Every "secret" is invented text.
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { gateTexts, readGatedText, readGatedTexts } from '../src/git/gated-read.ts';
import { GitRepo, gitCallCount } from '../src/git/run.ts';
import { gateText, readPolicy } from '../src/lib/read-gate.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';
import { cleanup, tmp } from './helpers.ts';

afterAll(() => cleanup());

const PW = ['hunter22', 'invented'].join('-');
const F = 'docs/research';
const POLICY = readPolicy(F, 256 * 1024);

function build(): { s: Scratch; sha: string; repo: GitRepo } {
  const s = scratchRepo();
  s.commit('docs: research', {
    'docs/research/ok/README.md': '# Fine\n\nA finding about layouts.\n',
    'docs/research/ok/notes.txt': 'plain notes\n',
    'docs/research/exec/run.md': 'run it\n',
    'docs/research/pw/README.md': `# Notes\n\nlogin\npassword: ${PW}\n`,
    'docs/research/late/README.md': `${'lorem ipsum '.repeat(300)}\nThe password is ${PW}\n`,
    'docs/research/cr/README.md': `${'lorem ipsum\r'.repeat(300)}password: ${PW}\r`,
    'docs/research/nul/README.md': 'text\u0000more\n',
    'docs/research/docker/README.md': '# Innocent\n',
    'docs/research/id_ed25519': 'not a key, but the name is denied\n',
    'docs/research/big/README.md': `# Big\n\n${'word '.repeat(60_000)}\n`,
    'docker/README.md': `The password is ${PW}\n`,
  });
  mkdirSync(join(s.dir, 'docs/research/linked'), { recursive: true });
  symlinkSync('../../../docker/README.md', join(s.dir, 'docs/research/linked/README.md'));
  s.commit('docs: a link');
  s.git('update-index', '--chmod=+x', 'docs/research/exec/run.md');
  s.git('commit', '--no-verify', '-m', 'docs: executable');
  s.git('update-index', '--add', '--cacheinfo', `160000,${s.head()},docs/research/sub.md`);
  s.git('commit', '--no-verify', '-m', 'docs: a submodule entry');
  return { s, sha: s.head(), repo: new GitRepo('scratch', s.dir) };
}

describe('readGatedText', () => {
  it('says shown, withheld, denied, outside, not-regular, binary, too-large, missing, with a plain reason and never the file text', async () => {
    const { sha, repo } = build();
    const paths = ['docs/research/ok/README.md', 'docs/research/ok/notes.txt', 'docs/research/exec/run.md', 'docs/research/pw/README.md', 'docs/research/late/README.md', 'docs/research/cr/README.md', 'docs/research/nul/README.md', 'docs/research/docker/README.md', 'docs/research/id_ed25519', 'docker/README.md', 'docs/research/linked/README.md', 'docs/research/sub.md', 'docs/research/ok', 'docs/research/big/README.md', 'docs/research/none.md', 'docs/research/../../docker/README.md', 'docs/research/a:b.md'];
    const got = await readGatedTexts(repo, sha, paths, POLICY);
    const verdicts = Object.fromEntries(paths.map((p) => [p, got.get(p)!.verdict]));
    expect(verdicts).toEqual({
      'docs/research/ok/README.md': 'shown',
      'docs/research/ok/notes.txt': 'shown',
      'docs/research/exec/run.md': 'shown',
      'docs/research/pw/README.md': 'withheld',
      'docs/research/late/README.md': 'withheld', // a secret far into the text
      'docs/research/cr/README.md': 'withheld', // a CR-only file
      'docs/research/nul/README.md': 'binary',
      'docs/research/docker/README.md': 'denied',
      'docs/research/id_ed25519': 'denied',
      'docker/README.md': 'outside',
      'docs/research/linked/README.md': 'not-regular',
      'docs/research/sub.md': 'not-regular',
      'docs/research/ok': 'not-regular', // a folder
      'docs/research/big/README.md': 'too-large',
      'docs/research/none.md': 'missing',
      'docs/research/../../docker/README.md': 'invalid',
      'docs/research/a:b.md': 'invalid',
    });
    expect(got.get('docs/research/ok/README.md')!.text).toContain('A finding about layouts');
    expect(got.get('docs/research/pw/README.md')).toMatchObject({ rule: 'labelled-value', line: 4, text: null });
    expect(got.get('docs/research/late/README.md')).toMatchObject({ rule: 'labelled-value', line: 2 });
    expect(got.get('docs/research/cr/README.md')).toMatchObject({ rule: 'labelled-value', line: 301 });
    expect(got.get('docs/research/docker/README.md')!.reason).toContain('the name is on the deny list');
    expect(got.get('docker/README.md')!.reason).toContain('outside the research folder');
    // nothing but the text of a shown file ever carries text
    for (const [p, r] of got) if (r.verdict !== 'shown') expect(r.text, p).toBeNull();
    expect(JSON.stringify([...got.values()].filter((r) => r.verdict !== 'shown'))).not.toContain(PW);
    expect(JSON.stringify([...got.values()].filter((r) => r.verdict !== 'shown'))).not.toContain('lorem');
  });

  it('the policy carries the folder, the cap and the deny rule: the documents feature passes its own', async () => {
    const { s, sha, repo } = build();
    s.commit('docs: guide', { 'docs/guide/a.md': 'A guide.\n', 'docs/guide/draft/b.md': 'Draft.\n', 'docs/guide/docker/c.md': 'A page about docker.\n', 'docs/research/ok/README.md': '# Fine\n' });
    const sha2 = s.head();
    const mine = readPolicy('docs/guide', 100, (p) => (p.includes('draft') ? 'is a draft' : null));
    expect((await readGatedText(repo, sha2, 'docs/guide/a.md', mine)).verdict).toBe('shown');
    expect((await readGatedText(repo, sha2, 'docs/guide/draft/b.md', mine)).verdict).toBe('denied');
    expect((await readGatedText(repo, sha2, 'docs/guide/docker/c.md', mine)).verdict).toBe('shown'); // its list, not the research one
    expect((await readGatedText(repo, sha2, 'docs/research/ok/README.md', mine)).verdict).toBe('outside');
    expect((await readGatedText(repo, sha, 'docs/research/ok/README.md', readPolicy(F, 10))).verdict).toBe('too-large');
    expect((await readGatedText(repo, sha, 'docs/research/ok/README.md', readPolicy(null, 1000))).verdict).toBe('outside'); // no folder: nothing is readable
    expect((await readGatedText(repo, sha, 'docs/research/ok/README.md', readPolicy('', 1000))).verdict).toBe('outside');
  });

  it('reads the blob BY THE OBJECT ID the tree entry returned, never by path again, and never calls catBlobs', async () => {
    const { s, sha } = build();
    const asked: string[] = [];
    class Spy extends GitRepo {
      override catBlobs(): never {
        throw new Error('catBlobs must not be called by the gated read');
      }
      override async readBlobsByOid(items: readonly { oid: string; size: number }[], maxBytes: number): Promise<Map<string, string | null>> {
        for (const i of items) asked.push(i.oid);
        return super.readBlobsByOid(items, maxBytes);
      }
    }
    const spy = new Spy('scratch', s.dir);
    const r = await readGatedText(spy, sha, 'docs/research/ok/README.md', POLICY);
    expect(r.verdict).toBe('shown');
    expect(asked).toEqual([s.git('rev-parse', `${sha}:docs/research/ok/README.md`)]);
  });

  it('a file renamed to a denied path with the same blob is judged by its path, and a replace ref changes nothing', async () => {
    const { s } = build();
    s.commit('docs: rename', { 'docs/research/secrets/README.md': '# Fine\n\nA finding about layouts.\n' });
    const sha = s.head();
    const repo = new GitRepo('scratch', s.dir);
    expect((await readGatedText(repo, sha, 'docs/research/secrets/README.md', POLICY)).verdict).toBe('denied');
    expect((await readGatedText(repo, sha, 'docs/research/ok/README.md', POLICY)).verdict).toBe('shown');
    const victim = s.git('rev-parse', `${sha}:docs/research/ok/README.md`);
    s.git('replace', victim, s.git('rev-parse', `${sha}:docker/README.md`));
    const after = await readGatedText(repo, sha, 'docs/research/ok/README.md', POLICY);
    expect(after.verdict).toBe('shown');
    expect(after.text).toContain('A finding about layouts');
  });

  it('many paths cost a bounded number of git processes: one ls-tree per 200 paths, one cat-file per batch', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 150; i++) files[`docs/research/t${i}/README.md`] = `# Topic ${i}\n\nA finding.\n`;
    const s = scratchRepo();
    s.commit('docs: many', files);
    const repo = new GitRepo('scratch', s.dir);
    const before = gitCallCount();
    const got = await readGatedTexts(repo, s.head(), Object.keys(files), POLICY);
    expect([...got.values()].filter((r) => r.verdict === 'shown').length).toBe(150);
    expect(gitCallCount() - before).toBeLessThanOrEqual(2);
  });
});

// F3 of the second review: in a partial clone (`git clone --filter=blob:none`) git fetches a missing blob from the remote the moment it is
// read. A read of the tracker must never open a remote: `GIT_NO_LAZY_FETCH=1` (src/git/env.ts) makes git fail instead, and the gate
// answers `error` (fail closed).
describe('a partial clone: a read fetches nothing', () => {
  const env = { PATH: process.env['PATH'] ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1' };
  const missing = (dir: string): string[] => execFileSync('git', ['-C', dir, 'rev-list', '--objects', '--missing=print', 'HEAD'], { encoding: 'utf8', env }).split('\n').filter((l) => l.startsWith('?'));
  it('a blob that is not in the clone is not fetched: the verdict is error, and the blob is still missing afterwards', async () => {
    const src = scratchRepo();
    src.commit('docs: research', { 'docs/research/ok/README.md': '# Fine\n\nA finding about layouts.\n' });
    src.git('config', 'uploadpack.allowFilter', 'true');
    const dir = join(tmp('tracker-partial-'), 'clone');
    execFileSync('git', ['clone', '-q', '--no-checkout', '--filter=blob:none', `file://${src.dir}`, dir], { env: { PATH: env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    const sha = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', env }).trim();
    expect(sha).toBe(src.head());
    const before = missing(dir);
    expect(before.length).toBeGreaterThanOrEqual(1); // the blobs are not here
    const repo = new GitRepo('partial', dir);
    const r = await readGatedText(repo, sha, 'docs/research/ok/README.md', POLICY);
    expect(r).toMatchObject({ verdict: 'error', text: null });
    expect(missing(dir)).toEqual(before); // nothing was fetched
    // the other reads of the tracker do not fetch either
    expect((await repo.catBlobs([{ sha, path: 'docs/research/ok/README.md' }])).get(`${sha}:docs/research/ok/README.md`) ?? null).toBeNull();
    expect(missing(dir)).toEqual(before);
    // and the same read in the full repository is shown (the test repository itself is fine)
    expect((await readGatedText(new GitRepo('full', src.dir), sha, 'docs/research/ok/README.md', POLICY)).verdict).toBe('shown');
  });
});

// m2 of the third review: the net judged the raw file while the page draws the text without its control, bidirectional and zero-width
// characters, so `pass<U+0001>word: V` passed the net and was drawn as `password: V`. The gate judges what the page draws, and serves it.
describe('the text that is judged is the text that is served', () => {
  const V = 'Zk3!x9Qm2rTb'; // invented
  const SPLIT: [string, string][] = [
    ['a C0 control', 'pass\u0001word'], ['a C1 control', 'pass\u0085word'], ['LRM', 'pass\u200eword'], ['ALM', 'pass\u061cword'], ['RLO', 'pass\u202eword'], ['an isolate', 'pass\u2066word'],
    ['a zero-width space', 'pass\u200bword'], ['a zero-width non-joiner', 'pass\u200cword'], ['a zero-width joiner', 'pass\u200dword'], ['a word joiner', 'pass\u2060word'], ['a byte order mark', 'pass\ufeffword'], ['a soft hyphen', 'pass\u00adword'],
    ['a tag character', 'pass\u{e0041}word'],
  ];
  it('a label split by a character the page does not draw is withheld; the served text of an innocent file has none of them', async () => {
    const files: Record<string, string> = { 'docs/research/fine/README.md': 'A fine finding\u200b about\u00ad layouts\u0001 and\u202e more.\n' };
    SPLIT.forEach(([, label], i) => { files[`docs/research/split${i}/README.md`] = `# Notes\n\n${label}: ${V}\n`; });
    files['docs/research/ctl-colon/README.md'] = `# Notes\n\npassword\u0001: ${V}\n`;
    const s = scratchRepo();
    s.commit('docs: research', files);
    const got = await readGatedTexts(new GitRepo('scratch', s.dir), s.head(), Object.keys(files), POLICY);
    SPLIT.forEach(([what], i) => expect(got.get(`docs/research/split${i}/README.md`)!.verdict, what).toBe('withheld'));
    expect(got.get('docs/research/ctl-colon/README.md')!.verdict).toBe('withheld');
    const fine = got.get('docs/research/fine/README.md')!;
    expect(fine.verdict).toBe('shown');
    expect(fine.text).toBe('A fine finding about layouts and more.\n'); // served = judged = what the page draws
  });
});

// m5 of the third review: the net is synchronous, and the import judges 200 files in one loop (200 hostile 512 KB files held the server for about 19 s).
describe('the net does not hold the event loop for a whole batch', () => {
  it('between two files of a large batch the event loop turns and a timer fires; the answers are those of one-by-one judging', async () => {
    const hostile = 'Cookie:'.repeat(30_000); // about 210 KB: a few milliseconds of the net each
    const texts = Array.from({ length: 24 }, (_, i) => `${hostile}${i}\nplain text ${i}\n`);
    let turns = 0;
    let stop = false;
    const tick = (): void => {
      if (stop) return;
      turns++;
      setImmediate(tick);
    };
    setImmediate(tick);
    let timers = 0;
    const iv = setInterval(() => timers++, 1);
    const out = await gateTexts(texts);
    stop = true;
    clearInterval(iv);
    expect(out.length).toBe(24);
    expect(turns, 'a turn of the event loop after every file but the first').toBeGreaterThanOrEqual(23);
    expect(timers, 'a timer was served during the batch').toBeGreaterThan(0);
    expect(out.map((o) => o.finding)).toEqual(texts.map((t) => gateText(t).finding));
  });
});
