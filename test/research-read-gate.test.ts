// The research read gate (B1 of the documents design review): a research record's repository location is accepted and read only
// inside the research folder, only as a regular text file, never on the deny list, and never when the text looks like a secret.
// Scratch git repositories made here; no real repository. Every "secret" is invented text.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery, sendMutation } from '../src/cli/client.ts';
import { DENIED_SENTENCE, WITHHELD_SENTENCE } from '../src/lib/read-gate.ts';
import { loadConfig, parseLegacySettings } from '../src/config.ts';
import { exportText } from '../src/ops/export.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { cleanup, startTestServer, tmp, track, type TestServer } from './helpers.ts';
import { MANIFEST_PATH, manifestOf } from './registry-fixture.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';
import { invariant } from './research-invariant.ts';

let g: Graph;
let S: TestServer | null = null;
let R: Scratch;

beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
afterEach(async () => {
  await S?.close();
  S = null;
});
beforeEach(async () => {
  await reset(g.driver, 140);
});

const PW = ['hunter22', 'invented'].join('-'); // an invented value: it must appear in no answer
const NOT_READABLE = /not readable/;

function build(): Scratch {
  const r = scratchRepo({ 'README.md': 'scratch\n' }, 'chore: root');
  r.git('checkout', '-q', '-b', 'integrate/0.8.0');
  r.commit('docs: research and a file that must never be served', {
    'docker/README.md': `# Dev database\n\nThe password is ${PW}\n`,
    'docs/architecture/view-kit.md': `# kit\n\npassword: ${PW}\n`,
    'docs/research/normal/notes.md': '# Normal notes\n\nA fine finding about layouts, in a file.\n',
    'docs/research/normal/README.md': '# Normal research\n\nA fine finding about layouts. Tokens and passwords are discussed only in general terms.\n',
    'docs/research/pw-line/README.md': `# Notes\n\nlogin\npassword: ${PW}\n`,
    'docs/research/pw-table/README.md': `# Notes\n\n| Name | Value |\n|---|---|\n| Password | ${PW} |\n`,
    'docs/research/key/README.md': `# Notes\n\n-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAL${PW}\n-----END RSA PRIVATE KEY-----\n`,
    'docs/research/nul/README.md': 'text\u0000more\n',
    'docs/research/secrets/README.md': '# Innocent text inside a denied folder\n',
    'docs/research/*.md': 'STAR FILE text\n',
    'docs/research/other.md': 'OTHER FILE text\n',
    'docs/research/a.md': 'A FILE text\n',
    'docs/research/big/README.md': `# Big\n\n${'password='.repeat(28_000)}\n`, // one line of about 250 KB, under the 256 KB cap
    'docs/research/huge/README.md': `${'password='.repeat(60_000)}\n`, // 540 KB: over the cap
  });
  // a symlink inside the research folder that points at a file outside it
  mkdirSync(join(r.dir, 'docs/research/linked'), { recursive: true });
  symlinkSync('../../../docker/README.md', join(r.dir, 'docs/research/linked/README.md'));
  symlinkSync('../../docker/README.md', join(r.dir, 'docs/research/link.md'));
  r.commit('docs: symlinks');
  // a gitlink (a submodule entry) named like a text file
  r.git('update-index', '--add', '--cacheinfo', `160000,${r.head()},docs/research/sub.md`);
  r.git('commit', '--no-verify', '-m', 'docs: a gitlink');
  return r;
}

const start = (dir: string): Promise<TestServer> => startTestServer({ config: { repo: dir, reference_checkouts: [], repos: [{ name: 'acme-app', path: dir }], code_reference: 'integrate/0.8.0' } });
const gql = <T>(q: string, v: Record<string, unknown> = {}): Promise<T> => runQuery<T>(S!.url, q, v);
const agent = { by: 'builder' };

/** A research record as an older version could have stored it: a location the write path now refuses. */
let nextPlant = 901;
async function plant(path: string, repo = 'acme-app'): Promise<string> {
  const id = `R-${nextPlant++}`;
  await g.cypher(`CREATE (r:Research:Record {id: $id, uid: $uid, title: $title, summary: '', date: '2026-12-01', state: 'current', stateBy: 'person', origin: 'person', addedBy: 'old', at: datetime(), gone: false, repo: $repo, path: $path})`, { id, uid: `research:${id}`, title: `Planted ${path}`.slice(0, 100), repo, path });
  return id;
}
interface Page { readme: string | null; readmeNote: string | null }
const page = async (id: string): Promise<{ page: Page; raw: string }> => {
  const raw = await gql<{ researchPage: Page }>(`query($id: ID!) { researchPage(id: $id) { id title readme readmeNote location { text } } }`, { id });
  return { page: raw.researchPage, raw: JSON.stringify(raw) };
};
const add = (location: string): ReturnType<typeof sendMutation> => sendMutation(S!.url, 'addResearch', { title: 'T', location }, agent);
const people = async (): Promise<number> => Number((await g.cypher(`MATCH (r:Research {origin: 'person'}) WHERE r.addedBy = 'builder' RETURN count(r) AS n`))[0]!['n']);

describe('research read gate', () => {
  it('writing: a repository location outside the research folder is refused with the folder named, and nothing is stored', async () => {
    R = build();
    S = await start(R.dir);
    const refusedLocations = ['docker/README.md', 'acme-app:docker/README.md', 'docs/architecture/view-kit.md', 'README.md', 'docs/research', 'docs/research/../../docker/README.md', 'acme-app:docs/research/../docker/README.md', '-rf.md', 'docs/research/-x.md', 'docs/research/a:b.md', 'docs/research/secrets/a.md', 'docs/research/.env', 'docs/research/x/docker/README.md', 'docs/research/my-credentials.md'];
    for (const location of refusedLocations) {
      const r = await add(location);
      expect(r.kind, location).not.toBe('ok');
      expect(JSON.stringify(r), location).not.toContain(PW);
    }
    expect(JSON.stringify(await add('docker/README.md'))).toContain('docs/research/'); // the plain message names the folder
    expect(await people()).toBe(0);
    // the CLI shows the same message
    const c = await track(S, 'research', 'add', '--title', 'T', '--location', 'docker/README.md');
    expect(c.code).not.toBe(0);
    expect(c.out + c.err).toContain('docs/research/');
    // a location inside the folder, a web address and a vault path are as before
    expect((await add('docs/research/normal/notes.md')).kind).toBe('ok');
    expect(JSON.stringify(await add('docs/research/normal'))).toContain('nothing to add'); // a topic folder is the import's
    expect((await add('https://example.com/paper')).kind).toBe('ok');
  }, 120_000);

  it('reading: a stored location outside the folder is not readable, and says so; a normal research README still shows', async () => {
    R = build();
    S = await start(R.dir);
    for (const path of ['docker/README.md', 'docs/architecture/view-kit.md', 'docker', 'docs/research/../../docker/README.md', '-x.md', 'docs/research/a:b.md', 'docs/research/-x.md']) {
      const { page: p, raw } = await page(await plant(path));
      expect({ path, readme: p.readme, note: p.readmeNote }).toEqual({ path, readme: null, note: expect.stringMatching(NOT_READABLE) });
      expect(raw, path).not.toContain(PW);
    }
    const ok = await page((await (async () => { const r = await add('docs/research/normal/notes.md'); return (r as { done: { id: string } }).done.id; })()));
    expect(ok.page.readme).toContain('A fine finding about layouts, in a file');
    expect(ok.page.readmeNote).toBeNull();
    const file = await page(await plant('docs/research/normal/README.md'));
    expect(file.page.readme).toContain('A fine finding about layouts');
  }, 120_000);

  it('reading: a symlink inside the folder (to a file outside it), a gitlink, a directory named like a file and a denied name are not served', async () => {
    R = build();
    S = await start(R.dir);
    for (const path of ['docs/research/link.md', 'docs/research/linked', 'docs/research/linked/README.md', 'docs/research/sub.md', 'docs/research/nul', 'docs/research/nul/README.md']) {
      const { page: p, raw } = await page(await plant(path));
      expect(p.readme, path).toBeNull();
      expect(p.readmeNote, path).toMatch(NOT_READABLE);
      expect(raw, path).not.toContain(PW);
    }
    // a denied name has its own sentence (the name is on the deny list), not "outside the research folder"
    for (const path of ['docs/research/secrets', 'docs/research/secrets/README.md']) {
      const { page: p, raw } = await page(await plant(path));
      expect(p.readme, path).toBeNull();
      expect(p.readmeNote, path).toBe(DENIED_SENTENCE);
      expect(p.readmeNote, path).not.toMatch(/outside/);
      expect(raw, path).not.toContain(PW);
    }
  }, 120_000);

  it('reading: a password line, a password table cell and a private key header withhold the whole text; the record still shows', async () => {
    R = build();
    S = await start(R.dir);
    for (const topic of ['pw-line', 'pw-table', 'key']) {
      const id = await plant(`docs/research/${topic}`);
      const { page: p, raw } = await page(id);
      expect(p.readme, topic).toBeNull();
      expect(p.readmeNote, topic).toBe(WITHHELD_SENTENCE);
      expect(raw, topic).not.toContain(PW);
      expect(raw).not.toContain('Notes'); // the whole text, not only the line
      expect(p).toBeDefined();
      expect(raw).toContain(`"id":"${id}"`); // the record itself shows
    }
  }, 120_000);

  it('reading: a name that looks like a pathspec is only itself (the flag itself is proved in git-layer.test.ts, "--literal-pathspecs changes the answer")', async () => {
    R = build();
    S = await start(R.dir);
    const star = await page(await plant('docs/research/*.md'));
    expect(star.page.readme).toBe('STAR FILE text\n');
    for (const path of ['docs/research/[ab].md', 'docs/research/?.md', 'docs/research/:(top)a.md', 'docs/research/*/README.md']) {
      const r = await page(await plant(path));
      expect(r.page.readme, path).toBeNull();
    }
    const a = await page(await plant('docs/research/a.md'));
    expect(a.page.readme).toBe('A FILE text\n');
  }, 120_000);

  it('reading: a refs/replace on the blob does not change what is served', async () => {
    R = build();
    S = await start(R.dir);
    const id = await plant('docs/research/normal/README.md');
    const before = (await page(id)).page.readme;
    expect(before).toContain('A fine finding');
    const victim = R.git('rev-parse', 'HEAD:docs/research/normal/README.md');
    const other = R.git('rev-parse', 'HEAD:docker/README.md');
    R.git('replace', victim, other);
    expect(R.git('cat-file', 'blob', victim)).toContain(PW); // git itself now serves the replacement: the hole the wrapper closes
    const after = await page(id);
    expect(after.page.readme).toBe(before);
    expect(after.raw).not.toContain(PW);
  }, 120_000);

  it('reading: a 250 KB single line and a 540 KB one are answered and not shown', async () => {
    R = build();
    S = await start(R.dir);
    const big = await plant('docs/research/big');
    const huge = await plant('docs/research/huge');
    const normal = await plant('docs/research/normal');
    expect((await page(normal)).page.readme).toContain('A fine finding');
    // no bound in milliseconds on a round trip through git, GraphQL and the database (F6): that the net is linear on such a line is
    // proved in read-gate.test.ts; here the page must answer, inside the test's own time limit, with the right sentence
    const b = await page(big);
    expect(b.page.readme).toBeNull();
    expect(b.page.readmeNote).toBe(WITHHELD_SENTENCE);
    const h = await page(huge);
    expect(h.page.readme).toBeNull(); // over the 256 KB cap: not served at all
    expect(h.page.readmeNote).toMatch(/not a plain text file of a size the page shows/);
  }, 120_000);

  it('git: the file names a test made are real tree entries (the scratch repository holds a symlink and a gitlink)', () => {
    R = build();
    const l = execFileSync('git', ['-C', R.dir, 'ls-tree', 'HEAD', 'docs/research/link.md', 'docs/research/sub.md'], { encoding: 'utf8' });
    expect(l).toContain('120000');
    expect(l).toContain('160000');
  });
});

// ───────────────────────── the import, the check, the setting ─────────────────────────

const FEATURES_MIN = manifestOf([{ id: 'alpha.one', area: 'alpha', edition: 'community', status: 'shipped', description: 'd', package: '@acme/alpha', since: '0.1.0' }]);
const M_FRONT = 'zzfrontvalueinvented';
const M_KEY = 'zzfrontkeyinvented';
const M_TITLE = 'zztitleinvented';
const M_SUMMARY = 'zzsummaryinvented';
const M_DENIED = 'zzdeniedtextinvented';
const ALL_MARKERS = [PW, M_FRONT, M_KEY, M_TITLE, M_SUMMARY, M_DENIED];

function buildImport(extra: Record<string, string> = {}): Scratch {
  const r = scratchRepo({ 'README.md': 'scratch\n' }, 'chore: root');
  r.git('checkout', '-q', '-b', 'integrate/0.8.0');
  r.commit('chore: registry and research', {
    [MANIFEST_PATH]: FEATURES_MIN,
    'packages/alpha/package.json': JSON.stringify({ name: '@acme/alpha' }),
    'packages/alpha/src/a.ts': 'a\n',
    'docs/research/ok/README.md': '# Fine research\n\nDate: 2026-12-02\n\nA fine finding about alpha.one and layouts.\n',
    // M1: a secret in the first paragraph, a front matter entry that matches nothing and an unknown key
    'docs/research/leak-pw/README.md': `---\nabout:\n  - ${M_FRONT}\n${M_KEY}: 1\n---\n# DB access ${M_TITLE}\n\nDate: 2026-11-07\n\nPassword: ${PW} for the dev database. ${M_SUMMARY}\n`,
    // the secret is in the title
    'docs/research/leak-title/README.md': `# password: ${PW}\n\nSome text ${M_SUMMARY}.\n`,
    // a topic whose name is on the deny list, with innocent text that must not be imported either
    'docs/research/docker/README.md': `# Docker notes ${M_DENIED}\n\nA summary ${M_DENIED} that alpha.one names.\n`,
    // the secret is after 3,000 characters of one line, in a CR-only file
    'docs/research/leak-cr/README.md': `# Notes ${M_TITLE}\r${'lorem ipsum\r'.repeat(300)}password: ${PW}\r`,
    ...extra,
  });
  mkdirSync(join(r.dir, 'docs/research/linked'), { recursive: true });
  symlinkSync('../../../README.md', join(r.dir, 'docs/research/linked/README.md'));
  r.commit('docs: a link');
  return r;
}

const startImport = (dir: string, over: Record<string, unknown> = {}): Promise<TestServer> =>
  startTestServer({ config: { repo: dir, reference_checkouts: [], repos: [{ name: 'acme-app', path: dir }], code_reference: 'integrate/0.8.0', ...over } });

interface Row { id: string; title: string; summary: string; notShown: string | null; location: { path: string | null } }
const LIST = `query($s: String) { researchList(search: $s, limit: 500) { id title summary date notShown location { path } about { id kind } } }`;

describe('the import does not leak what the page withholds (M1)', () => {
  it('a secret in the title, the summary or the front matter, a denied topic name and a CR-only file: the invented values appear nowhere', async () => {
    R = buildImport();
    S = await startImport(R.dir);
    expect(await S.srv.jobs.syncNow()).toMatch(/research import/);
    const all = (await gql<{ researchList: Row[] }>(LIST, { s: null })).researchList;
    const byPath = new Map(all.map((r) => [r.location.path, r]));
    expect([...byPath.keys()].sort()).toEqual(['docs/research/docker', 'docs/research/leak-cr', 'docs/research/leak-pw', 'docs/research/leak-title', 'docs/research/linked', 'docs/research/ok']);
    // kept as records, with the topic name as title, an empty summary and the flag
    expect(byPath.get('docs/research/leak-pw')).toMatchObject({ title: 'leak-pw', summary: '', notShown: 'not shown: looks like it holds a secret' });
    expect(byPath.get('docs/research/leak-title')).toMatchObject({ title: 'leak-title', summary: '', notShown: 'not shown: looks like it holds a secret' });
    expect(byPath.get('docs/research/leak-cr')).toMatchObject({ title: 'leak-cr', summary: '', notShown: 'not shown: looks like it holds a secret' });
    expect(byPath.get('docs/research/docker')).toMatchObject({ title: 'docker', summary: '', notShown: 'not shown: the name is on the deny list' });
    expect(byPath.get('docs/research/linked')).toMatchObject({ summary: '', notShown: 'not shown: not a plain text file' });
    expect(byPath.get('docs/research/ok')).toMatchObject({ title: 'Fine research', notShown: null, summary: expect.stringContaining('A fine finding') });
    // no link was made from a withheld file's text (alpha.one in the denied one)
    expect((byPath.get('docs/research/docker') as unknown as { about: unknown[] }).about).toEqual([]);
    // every answer that serves research or its derivatives
    const seen: Record<string, string> = { list: JSON.stringify(all) };
    for (const r of all) seen[`page ${r.location.path}`] = (await page(r.id)).raw;
    for (const m of ALL_MARKERS) {
      const hits = (await gql<{ researchList: Row[] }>(LIST, { s: m })).researchList;
      expect(hits, `search for ${m}`).toEqual([]);
    }
    seen['export'] = (await exportText(g.driver)).text;
    seen['doctor'] = (await track(S, 'doctor', '--json')).out;
    seen['check'] = (await track(S, 'research', 'check')).out;
    for (const [where, text] of Object.entries(seen)) for (const m of ALL_MARKERS) expect(text, `${m} in ${where}`).not.toContain(m);
    // the properties on the node itself hold nothing of the files either
    const nodes = await g.cypher(`MATCH (r:Research) WHERE r.notShown IS NOT NULL RETURN r.summary AS summary, r.badAbout AS bad, r.frontIssues AS issues, r.date AS date`);
    expect(nodes.length).toBe(5);
    for (const n of nodes) expect(JSON.stringify(n)).not.toMatch(/invented|Password|2026-11-07/);
    // the doctor says it in one information line with the path only
    const d = JSON.parse(seen['doctor']!) as { lists: { key: string; information: boolean; lines: { text: string }[] }[] };
    const line = d.lists.find((l) => l.key === 'research-not-shown')!;
    expect(line.information).toBe(true);
    expect(line.lines.map((l) => l.text).sort()).toEqual([
      expect.stringMatching(/\(docs\/research\/docker\): not shown: the name is on the deny list$/),
      expect.stringMatching(/\(docs\/research\/leak-cr\): not shown: looks like it holds a secret$/),
      expect.stringMatching(/\(docs\/research\/leak-pw\): not shown: looks like it holds a secret$/),
      expect.stringMatching(/\(docs\/research\/leak-title\): not shown: looks like it holds a secret$/),
      expect.stringMatching(/\(docs\/research\/linked\): not shown: not a plain text file$/),
    ].map((m) => m).sort());
    // the front matter of the withheld file reaches no front-matter doctor list
    expect(d.lists.find((l) => l.key === 'research-front-matter-ids')).toBeUndefined();
  }, 120_000);

  // F1 of the second review. What an older import stored (title, summary, front matter lines, links from the text) must not outlive a file
  // that the gate does not pass NOW: the import that visits a topic rewrites it, and every record it does NOT visit is blanked.
  const M_STALE = 'zzstalemarkerinvented';
  const OLD_DATE = '2026-11-07';
  /** A record as the import before the gate stored it: the marker in every field that came from the README. `origin` person = a person's record the old import wrote over. */
  async function plantOld(id: string, path: string, origin: 'import' | 'person' = 'import'): Promise<void> {
    await g.cypher(
      `CREATE (r:Research:Record {id: $id, uid: $uid, title: $t, summary: $s, date: $d, state: 'current', stateBy: $origin, origin: $origin, addedBy: $origin, at: datetime(), gone: false, repo: 'acme-app', path: $path, readme: $path + '/README.md', badAbout: [$b], frontIssues: [$i]})`,
      { id, uid: `research:${id}`, t: `Old title ${M_STALE}`, s: `Password: ${M_STALE} for the dev database`, d: OLD_DATE, path, origin, b: `about: ${M_STALE}`, i: `front matter key "${M_STALE}"` },
    );
  }
  /** Old leaks on every imported record of the graph, as if the import before the gate had written them. */
  const leakIntoAll = (): Promise<unknown> =>
    g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL SET r.title = $t, r.summary = $s, r.badAbout = [$b], r.frontIssues = [$i], r.date = $d, r.notShown = null`, { t: `Old title ${M_STALE}`, s: `Password: ${M_STALE}`, b: `about: ${M_STALE}`, i: `key ${M_STALE}`, d: OLD_DATE });
  const oldKey = (): Promise<unknown> => g.cypher(`MATCH (r:Repository) SET r.researchKey = 'v2|rf=docs/research|old'`); // what the version before the gate stored
  /** Every answer that serves research or something made from it; the marker and the old date must be in none. */
  async function nowhere(ids: string[]): Promise<void> {
    await invariant(g, 'after a sync'); // round 4: every imported record has the proof of this gate version or is blank
    const all = (await gql<{ researchList: Row[] }>(LIST, { s: null })).researchList;
    const seen: Record<string, string> = { researchList: JSON.stringify(all) };
    seen['search'] = JSON.stringify((await gql<{ researchList: Row[] }>(LIST, { s: M_STALE })).researchList);
    expect((await gql<{ researchList: Row[] }>(LIST, { s: M_STALE })).researchList, 'search for the marker').toEqual([]);
    for (const id of ids) seen[`researchPage ${id}`] = JSON.stringify(await gql(`query($id: ID!) { researchPage(id: $id) { id title summary date notShown readme readmeNote badAbout about { id source } location { text gone } } }`, { id }));
    seen['researchAbout'] = JSON.stringify(await gql(`query($id: ID!) { researchAbout(id: $id) { id title summary } }`, { id: 'alpha.one' }));
    seen['exportText'] = (await exportText(g.driver)).text;
    seen['doctor'] = (await track(S!, 'doctor', '--json')).out;
    seen['doctor text'] = (await track(S!, 'doctor')).out;
    for (const [where, text] of Object.entries(seen)) {
      expect(text.length, where).toBeGreaterThan(0);
      expect(text, `the marker in ${where}`).not.toContain(M_STALE);
    }
    expect(JSON.stringify((await g.cypher(`MATCH (r:Research) WHERE r.id IN $ids RETURN r.date AS d`, { ids })))).not.toContain(OLD_DATE);
  }
  const node = async (id: string): Promise<Record<string, unknown>> => (await g.cypher(`MATCH (r:Research {id: $id}) OPTIONAL MATCH (r)-[a:ABOUT]->() WHERE a.source IN ['readme', 'text'] RETURN r.title AS title, r.summary AS summary, r.badAbout AS bad, r.frontIssues AS issues, r.date AS date, r.gone AS gone, r.notShown AS notShown, r.origin AS origin, count(a) AS links`, { id }))[0]!;
  const BLANK = { summary: '', bad: [], issues: [], date: null, links: 0 };

  it('F1: a deleted topic, a README over the size limit and a topic folder with no README lose what an older import stored; the records and hand-made links stay', async () => {
    R = buildImport({ 'docs/research/huge/README.md': `# H ${M_STALE}\n\n${'word '.repeat(130_000)}\n`, 'docs/research/noreadme/notes.md': `notes only ${M_STALE}\n` });
    S = await startImport(R.dir);
    // two records a person added by hand: the targets of the links
    const t1 = ((await add('https://example.com/paper-one')) as { done: { id: string } }).done.id;
    const t2 = ((await add('https://example.com/paper-two')) as { done: { id: string } }).done.id;
    await plantOld('R-801', 'docs/research/deleted-topic');
    await plantOld('R-802', 'docs/research/huge');
    await plantOld('R-803', 'docs/research/noreadme');
    await plantOld('R-804', 'docs/research/ok'); // control: still there and shown
    await plantOld('R-805', 'docs/research/deleted-too', 'person'); // a person's record the old import wrote its text over
    const stale = ['R-801', 'R-802', 'R-803', 'R-805'];
    // the old import's own links (made from the README text) and one link a person made by hand
    await g.cypher(`MATCH (r:Research) WHERE r.id IN $ids MATCH (t:Research {id: $t}) CREATE (r)-[:ABOUT {source: 'readme', state: 'linked', at: datetime()}]->(t) CREATE (r)-[:ABOUT {source: 'text', state: 'suggested', at: datetime()}]->(t)`, { ids: [...stale, 'R-804'], t: t1 });
    for (const id of stale) expect((await sendMutation(S.url, 'researchAlso', { id, target: t2 }, agent)).kind, id).toBe('ok');
    expect(await S.srv.jobs.syncNow()).toMatch(/research import/);
    // every record is kept
    expect((await g.cypher(`MATCH (r:Research) WHERE r.id IN $ids RETURN count(r) AS n`, { ids: [...stale, 'R-804', t1, t2] }))[0]!['n']).toEqual(7);
    expect(await node('R-801')).toMatchObject({ ...BLANK, title: 'deleted-topic', gone: true, notShown: 'not shown: the import did not read this location' });
    expect(await node('R-802')).toMatchObject({ ...BLANK, date: '2026-12-01', title: 'huge', gone: false, notShown: 'not shown: larger than the import reads' }); // the date of the commit (from git), not the old Date line
    expect(await node('R-803')).toMatchObject({ ...BLANK, title: 'noreadme', gone: false, notShown: 'not shown: the import did not read this location' });
    expect(await node('R-805')).toMatchObject({ ...BLANK, title: 'deleted-too', gone: true, origin: 'person' });
    // the control was read again: its text is the file's, and the old import's link to the paper is gone because the file does not name it
    expect(await node('R-804')).toMatchObject({ title: 'Fine research', summary: expect.stringContaining('A fine finding'), date: '2026-12-02', notShown: null });
    // the link a person made is a judgement, not an edge of the import: it is still on every record
    for (const id of stale) {
      const p = await gql<{ researchPage: { about: { id: string; source: string }[] } }>(`query($id: ID!) { researchPage(id: $id) { about { id source } } }`, { id });
      expect(p.researchPage.about, id).toEqual([{ id: t2, source: 'person' }]);
    }
    // the two person records are untouched
    expect((await g.cypher(`MATCH (r:Research) WHERE r.id IN $ids RETURN collect(r.title) AS t`, { ids: [t1, t2] }))[0]!['t']).toEqual(['T', 'T']);
    await nowhere([...stale, 'R-804']);
    // the doctor says each one in a line with the path and a constant sentence
    const d = JSON.parse((await track(S, 'doctor', '--json')).out) as { lists: { key: string; lines: { text: string }[] }[] };
    const lines = d.lists.find((l) => l.key === 'research-not-shown')!.lines.map((l) => l.text);
    expect(lines).toContain('R-802 (docs/research/huge): not shown: larger than the import reads');
    expect(lines).toContain('R-801 (docs/research/deleted-topic): not shown: the import did not read this location');
  }, 180_000);

  it('F1: every record is cleaned when research_folder changes, and when it is emptied', async () => {
    R = buildImport({ 'docs/notes/alt/README.md': '# Alt topic\n\nSomething about layouts.\n' });
    S = await startImport(R.dir);
    await S.srv.jobs.syncNow();
    const before = (await g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL RETURN r.id AS id ORDER BY r.id`)).map((r) => String(r['id']));
    expect(before.length).toBe(6);
    await leakIntoAll();
    await S.close();
    S = null;
    S = await startImport(R.dir, { repos: [{ name: 'acme-app', path: R.dir, research_folder: 'docs/notes' }] });
    expect(await S.srv.jobs.syncNow()).toMatch(/research import/);
    for (const id of before) expect(await node(id), id).toMatchObject({ ...BLANK, notShown: 'not shown: the import did not read this location' });
    expect((await node(before[0]!))['title']).toMatch(/^[a-z-]+$/); // the last part of its path
    await nowhere(before);
    const all = (await gql<{ researchList: Row[] }>(LIST, { s: null })).researchList;
    expect(all.find((r) => r.location.path === 'docs/notes/alt')).toMatchObject({ title: 'Alt topic', notShown: null });
    // emptied: the topic of the other folder is cleaned too
    await leakIntoAll();
    await S.close();
    S = null;
    S = await startImport(R.dir, { repos: [{ name: 'acme-app', path: R.dir, research_folder: '' }] });
    expect(await S.srv.jobs.syncNow()).toMatch(/research import/);
    const ids = (await g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL RETURN r.id AS id`)).map((r) => String(r['id']));
    expect(ids.length).toBe(7);
    for (const id of ids) expect(await node(id), id).toMatchObject(BLANK);
    await nowhere(ids);
  }, 240_000);

  it('F1: a bare version bump imports again when the repository did not change; a sync that finds nothing changed still blanks a record with no proof (round 4)', async () => {
    R = buildImport();
    S = await startImport(R.dir);
    await S.srv.jobs.syncNow();
    await plantOld('R-811', 'docs/research/was-deleted-long-ago');
    await g.cypher(`MATCH (r:Research {path: 'docs/research/leak-pw'}) SET r.title = $t, r.summary = $s, r.badAbout = $b, r.frontIssues = $i, r.date = $d, r.notShown = null`, { t: `old ${M_STALE}`, s: `old ${M_STALE}`, b: [`about: ${M_STALE}`], i: [`front matter key "${M_STALE}"`], d: OLD_DATE });
    // the key the import stored is current: no import runs, but the sweep is part of the sync: a record with no proof of the current gate is blanked
    expect(await S.srv.jobs.syncNow()).not.toMatch(/research import from/);
    expect((await node('R-811'))['summary']).toBe('');
    await oldKey();
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    expect(await node('R-811')).toMatchObject({ ...BLANK, title: 'was-deleted-long-ago', gone: true });
    const row = (await g.cypher(`MATCH (r:Research {path: 'docs/research/leak-pw'}) RETURN r.id AS id, r.title AS t, r.summary AS s, r.badAbout AS b, r.frontIssues AS i, r.notShown AS n`))[0]!;
    expect(row).toMatchObject({ t: 'leak-pw', s: '', b: [], i: [], n: 'not shown: looks like it holds a secret' });
    await nowhere(['R-811', String(row['id'])]);
  }, 180_000);

  it('F1: research does not depend on the registry: with the registry gone, research is still read through the gate and a record with no proof is blanked', async () => {
    R = buildImport();
    S = await startImport(R.dir);
    await S.srv.jobs.syncNow();
    await plantOld('R-821', 'docs/research/gone-topic');
    R.commit('chore: the registry is gone', { [MANIFEST_PATH]: null });
    const line = await S.srv.jobs.syncNow();
    expect(line).toMatch(/registry import skipped/); // nothing of the features is written
    const ids = (await g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL RETURN r.id AS id`)).map((r) => String(r['id']));
    expect(ids.length).toBe(7);
    await nowhere(ids);
    expect(await node('R-821')).toMatchObject({ ...BLANK, title: 'gone-topic' }); // the research did not change: the sweep blanks it (`gone` is set by the next import that reads)
  }, 180_000);
});

describe('dragsilk research check: the dry run', () => {
  it('prints path, verdict, rule and line for every file under the research folder, never any text', async () => {
    R = buildImport({ 'docs/research/ok/notes.md': `# n\n\n${M_SUMMARY}\n`, 'docs/research/ok/deploy/notes.md': `X=${M_DENIED}\n`, 'docs/research/leak-pw/extra.md': `password = ${PW}\n` });
    S = await startImport(R.dir);
    const out = await track(S, 'research', 'check');
    expect(out.code).toBe(0);
    const text = out.out;
    for (const m of ALL_MARKERS.filter((x) => x !== M_SUMMARY)) expect(text).not.toContain(m);
    const line = (path: string): string => text.split('\n').find((l) => l.includes(` ${path} `) || l.includes(path + ' '))!;
    expect(line('docs/research/ok/README.md')).toMatch(/shown/);
    expect(line('docs/research/leak-pw/README.md')).toMatch(/withheld\s+labelled-value\s+\d+/);
    expect(line('docs/research/leak-pw/extra.md')).toMatch(/withheld\s+labelled-value\s+1$/);
    expect(line('docs/research/docker/README.md')).toMatch(/denied\s+deny-list/);
    expect(line('docs/research/ok/deploy/notes.md')).toMatch(/denied\s+deny-list/);
    expect(line('docs/research/linked/README.md')).toMatch(/not a regular file/);
    expect(line('docs/research/leak-cr/README.md')).toMatch(/withheld\s+labelled-value\s+302/);
    expect(text).toMatch(/\d+ files: 2 shown, 4 withheld, 2 denied, 1 not a regular file, 0 unreadable/);
    // the same through --json, and the text of the shown file is in neither
    const j = JSON.parse((await track(S, 'research', 'check', '--json')).out) as { path: string; verdict: string; rule: string | null; line: number | null; repo: string }[];
    expect(j.find((r) => r.path === 'docs/research/ok/notes.md')).toMatchObject({ verdict: 'shown', rule: null, line: null, repo: 'acme-app' });
    expect(Object.keys(j[0]!).sort()).toEqual(['line', 'path', 'repo', 'rule', 'verdict']);
    expect(JSON.stringify(j)).not.toContain(M_SUMMARY);
    // read only: nothing was written to the graph
    expect((await g.cypher(`MATCH (r:Research) RETURN count(r) AS n`))[0]!['n']).toEqual(0);
  }, 120_000);

  it('F4: one call reads at most research_check_max_files files and research_check_max_mb of text; the rest is listed as not checked', async () => {
    const big = (n: number): string => `# Notes ${n}\n\n${'lorem ipsum '.repeat(20_000)}\n`; // about 240 KB each, under the 256 KB the page shows
    R = buildImport({ 'docs/research/ok/b1.md': big(1), 'docs/research/ok/b2.md': big(2), 'docs/research/ok/b3.md': big(3), 'docs/research/ok/b4.md': big(4), 'docs/research/ok/b5.md': big(5), 'docs/research/ok/b6.md': big(6) });
    type CheckRow = { path: string; verdict: string; rule: string | null };
    // the file limit
    S = await startImport(R.dir, { research_check_max_files: 3 });
    const byFiles = JSON.parse((await track(S, 'research', 'check', '--json')).out) as CheckRow[];
    expect(byFiles.length).toBe(12); // every name is listed
    expect(byFiles.filter((r) => r.verdict !== 'not checked').length).toBe(3);
    expect(byFiles.filter((r) => r.verdict === 'not checked').every((r) => r.rule === 'limit')).toBe(true);
    const text = (await track(S, 'research', 'check')).out;
    expect(text).toMatch(/12 files: .* 9 not checked/);
    expect(text).toMatch(/research_check_max_files/);
    await S.close();
    S = null;
    // the size limit: 1 MB holds four of the 240 KB files and the small ones before them
    S = await startImport(R.dir, { research_check_max_mb: 1 });
    const bySize = JSON.parse((await track(S, 'research', 'check', '--json')).out) as CheckRow[];
    const unchecked = bySize.filter((r) => r.verdict === 'not checked').map((r) => r.path);
    expect(unchecked.length).toBeGreaterThanOrEqual(2);
    expect(unchecked).toContain('docs/research/ok/b6.md');
    expect(bySize.find((r) => r.path === 'docs/research/ok/b1.md')!.verdict).toBe('shown');
    await S.close();
    S = null;
    // the defaults check everything here
    S = await startImport(R.dir);
    const all = JSON.parse((await track(S, 'research', 'check', '--json')).out) as CheckRow[];
    expect(all.filter((r) => r.verdict === 'not checked')).toEqual([]);
    // the settings file refuses a limit that is not a positive whole number
    const dir = tmp('tracker-cfg-');
    const write = (o: Record<string, unknown>): string => {
      const p = join(dir, `c${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(p, JSON.stringify({ next_w: 1, port: 4601, ...o }));
      return p;
    };
    expect(loadConfig(write({ research_check_max_files: 200, research_check_max_mb: 8 }))).toMatchObject({ research_check_max_files: 200, research_check_max_mb: 8 });
    for (const bad of [{ research_check_max_files: 0 }, { research_check_max_files: 1.5 }, { research_check_max_mb: 0 }, { research_check_max_mb: 'many' }]) expect(() => loadConfig(write(bad)), JSON.stringify(bad)).toThrow(/research_check_max/);
  }, 240_000);

  it('reads git at the reference commit, not the working tree', async () => {
    R = buildImport();
    S = await startImport(R.dir);
    writeFileSync(join(R.dir, 'docs/research/ok/README.md'), `password: ${PW}\n`); // an uncommitted change
    writeFileSync(join(R.dir, 'docs/research/ok/new.md'), 'untracked\n');
    const j = JSON.parse((await track(S, 'research', 'check', '--json')).out) as { path: string; verdict: string }[];
    expect(j.find((r) => r.path === 'docs/research/ok/README.md')!.verdict).toBe('shown');
    expect(j.find((r) => r.path === 'docs/research/ok/new.md')).toBeUndefined();
  }, 120_000);
});

describe('research_folder: a setting of each repository', () => {
  it('the setting is read by the import, the gate and the add check; an empty folder means no readable research', async () => {
    R = buildImport({ 'docs/notes/alt/README.md': '# Alt topic\n\nSomething about layouts.\n', 'docs/notes/alt/more.md': 'more\n' });
    S = await startImport(R.dir, { repos: [{ name: 'acme-app', path: R.dir, research_folder: 'docs/notes' }] });
    await S.srv.jobs.syncNow();
    const all = (await gql<{ researchList: Row[] }>(LIST, { s: null })).researchList;
    expect(all.map((r) => r.location.path)).toEqual(['docs/notes/alt']); // the default folder is no longer read
    const alt = await page(all[0]!.id);
    expect(alt.page.readme).toContain('Something about layouts');
    // the add check names the repository's folder
    expect(JSON.stringify(await add('docs/research/ok/README.md'))).toContain('docs/notes/');
    expect((await add('docs/notes/alt/more.md')).kind).toBe('ok');
    expect(JSON.stringify(await add('docs/notes/alt'))).toContain('nothing to add');
    // a location the default folder would have allowed is not readable now
    const old = await page(await plant('docs/research/ok/README.md'));
    expect(old.page.readme).toBeNull();
    expect(old.page.readmeNote).toMatch(/not readable/);
    expect((await track(S, 'research', 'check')).out).toMatch(/docs\/notes\/alt\/README.md\s+shown/);
    await S.close();
    S = null;
    // empty: nothing is readable, nothing is imported, nothing can be added
    S = await startImport(R.dir, { repos: [{ name: 'acme-app', path: R.dir, research_folder: '' }] });
    await S.srv.jobs.syncNow();
    const none = (await gql<{ researchList: Row[] }>(LIST, { s: null })).researchList.filter((r) => r.location.path !== null && r.location.path !== 'docs/research/ok/README.md');
    expect(none.map((r) => r.location.path).sort()).toEqual(['docs/notes/alt', 'docs/notes/alt/more.md']); // kept, now "gone" or unreadable, never re-read
    expect(JSON.stringify(await add('docs/research/ok/more.md'))).toMatch(/no research folder/);
    expect((await page(await plant('docs/notes/alt/README.md'))).page.readmeNote).toMatch(/no research folder/);
    expect((await track(S, 'research', 'check')).out).toMatch(/0 files/);
  }, 180_000);

  it('the settings file refuses a research_folder that is not a plain relative folder, and takes an empty one', () => {
    const dir = tmp('tracker-cfg-');
    const write = (rf: unknown): string => {
      const p = join(dir, `c${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(p, JSON.stringify({ next_w: 1, port: 4601, repos: [{ name: 'a', path: '/a', research_folder: rf }] }));
      return p;
    };
    // repositories moved to the project profile: the settings file refuses them; the old parser (the split script's) still checks the folder
    expect(() => loadConfig(write('docs/notes/'))).toThrow(/"repos" moved to projects/);
    const legacy = (p: string): ReturnType<typeof parseLegacySettings> => parseLegacySettings(JSON.parse(readFileSync(p, 'utf8')), p);
    expect(legacy(write('docs/notes/')).repos![0]!.research_folder).toBe('docs/notes');
    expect(legacy(write('')).repos![0]!.research_folder).toBe('');
    for (const bad of ['/etc', '../x', 'docs/../x', 'docs//x', 'a b', 'docs/.git', 7]) expect(() => legacy(write(bad)), String(bad)).toThrow(/research_folder/);
  });
});
