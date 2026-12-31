// Round 4 of the research read gate, M1: old file text must not survive ANY sync, whatever the import did (it failed half way, the record
// is of a repository that is not configured now, the import could not run at all), and a rule change re-judges a repository that did
// not change. The invariant is tested itself (`invariant()`), after every sync of every test here.
// Scratch git repositories; every "secret" is invented text.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runQuery } from '../src/cli/client.ts';
import { exportText } from '../src/ops/export.ts';
import { GitError, GitRepo } from '../src/git/run.ts';
import { importRegistry } from '../src/registry/import.ts';
import { researchIfChanged as importIfChanged } from '../src/registry/research-import.ts';
import { GATE_PROOF_PREFIX, NOT_SHOWN } from '../src/registry/snapshot.ts';
import { invariant as checkInvariant, type BlankContext } from './research-invariant.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';
import { MANIFEST_PATH, manifestOf } from './registry-fixture.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';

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

const FEATURES_MIN = manifestOf([{ id: 'alpha.one', area: 'alpha', edition: 'community', status: 'shipped', description: 'd', package: '@acme/alpha', since: '0.1.0' }]);
const M = 'zzstalemarkerinvented';
const OLD_DATE = '2026-11-07';
const TREE: Record<string, string> = {
  [MANIFEST_PATH]: FEATURES_MIN,
  'packages/alpha/package.json': JSON.stringify({ name: '@acme/alpha' }),
  'packages/alpha/src/a.ts': 'a\n',
  'docs/research/ok/README.md': '# Fine research\n\nDate: 2026-12-02\n\nA fine finding about alpha.one and layouts.\n',
  'docs/research/second/README.md': '# Second\n\nAnother fine finding.\n',
};

function repoWith(extra: Record<string, string | null> = {}, branch = 'integrate/0.8.0'): Scratch {
  const r = scratchRepo({ 'README.md': 'scratch\n' }, 'chore: root');
  r.git('checkout', '-q', '-b', branch);
  r.commit('chore: registry and research', { ...TREE, ...extra });
  return r;
}
const config = (dir: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ repo: dir, reference_checkouts: [], repos: [{ name: 'acme-app', path: dir }], code_reference: 'integrate/0.8.0', ...over });
const start = (cfg: Record<string, unknown>): Promise<TestServer> => startTestServer({ config: cfg });

/** A record as the import before the gate stored it: the marker in every field that came from a README. */
async function plantOld(id: string, path: string, o: { repo?: string; origin?: 'import' | 'person'; edges?: boolean } = {}): Promise<void> {
  const origin = o.origin ?? 'import';
  await g.cypher(
    `CREATE (r:Research:Record {id: $id, uid: $uid, title: $t, summary: $s, date: $d, state: 'current', stateBy: $origin, origin: $origin, addedBy: $origin, at: datetime(), gone: false, repo: $repo, path: $path, readme: $path + '/README.md', badAbout: [$b], frontIssues: [$i]})`,
    { id, uid: `research:${id}`, t: `Old title ${M}`, s: `Password: ${M} for the dev database`, d: OLD_DATE, path, origin, repo: o.repo ?? 'acme-app', b: `about: ${M}`, i: `front matter key "${M}"` },
  );
  if (o.edges !== false) {
    await g.cypher(`MERGE (t:Record {uid: 'bug:B-1'}) ON CREATE SET t.id = 'B-1'`);
    await g.cypher(`MATCH (r:Research {id: $id}) MATCH (t:Record {uid: 'bug:B-1'}) CREATE (r)-[:ABOUT {source: 'readme', state: 'linked', at: datetime()}]->(t) CREATE (r)-[:ABOUT {source: 'text', state: 'suggested', at: datetime()}]->(t)`, { id });
  }
}
/** Old leaks on every imported record of the graph (a rule changed under a repository that did not). */
const leakIntoAll = (): Promise<unknown> =>
  g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL SET r.title = $t, r.summary = $s, r.badAbout = [$b], r.frontIssues = [$i], r.date = $d, r.notShown = null`, { t: `Old title ${M}`, s: `Password: ${M}`, b: `about: ${M}`, i: `key ${M}`, d: OLD_DATE });

const node = async (id: string): Promise<Record<string, unknown>> =>
  (await g.cypher(`MATCH (r:Research {id: $id}) OPTIONAL MATCH (r)-[a:ABOUT]->() WHERE a.source IN ['readme', 'text'] RETURN r.title AS title, r.summary AS summary, r.badAbout AS bad, r.frontIssues AS issues, r.date AS date, r.gone AS gone, r.notShown AS notShown, count(a) AS links`, { id }))[0]!;
const BLANK = { summary: '', bad: [], issues: [], date: null, links: 0 };

const invariant = (where: string, ctx?: BlankContext): Promise<void> => checkInvariant(g, where, ctx);
/** The marker (and the old date) in no answer that serves research or something made from it. */
async function nowhere(): Promise<void> {
  const list = await runQuery<unknown>(S!.url, `{ researchList(limit: 500) { id title summary date notShown } }`, {});
  const seen: Record<string, string> = { list: JSON.stringify(list), search: JSON.stringify(await runQuery<unknown>(S!.url, `{ researchList(search: "${M}") { id title summary } }`, {})), exportText: (await exportText(g.driver)).text, doctor: (await track(S!, 'doctor', '--json')).out };
  for (const [where, text] of Object.entries(seen)) {
    expect(text.length, where).toBeGreaterThan(0);
    expect(text, `the marker in ${where}`).not.toContain(M);
    expect(text, `the old date in ${where}`).not.toContain(OLD_DATE);
  }
}
const rows = async (): Promise<string> => JSON.stringify(await g.cypher(`MATCH (r:Research) RETURN r.id AS id, r.title AS t, r.summary AS s, r.date AS d, r.gone AS g, r.notShown AS n, r.badAbout AS b ORDER BY r.id`));

describe('M1: the clean-up is guaranteed, not best effort', () => {
  it('a: the import fails half way; the next sync runs the import again and the old text is gone (the key is written last)', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    await invariant('first sync', OK_CTX);
    await plantOld('R-801', 'docs/research/deleted-topic');
    await leakIntoAll();
    // a new topic in the tree: the next import must make an id for it, and cannot
    R.commit('docs: a new topic', { 'docs/research/new-topic/README.md': '# New\n\nA new finding.\n' });
    await g.cypher(`MERGE (c:Counter {id: 'research'}) SET c.value = true, c.lock = 0`); // "Cannot add Boolean and Long" inside writeResearch
    const first = await S.srv.jobs.syncNow();
    expect(first).toMatch(/research import failed/);
    await invariant('after the failed sync', OK_CTX);
    await g.cypher(`MATCH (c:Counter {id: 'research'}) SET c.value = 900`); // repaired
    const second = await S.srv.jobs.syncNow();
    expect(second, 'the second sync must import again, not say unchanged').toMatch(/research import from/);
    expect(await node('R-801')).toMatchObject({ ...BLANK, title: 'deleted-topic', gone: true });
    await invariant('after the repaired sync', OK_CTX);
    await nowhere();
  }, 240_000);

  it('b: a record of a repository that is not configured (removed, or renamed) is blanked too', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await plantOld('R-808', 'docs/research/other', { repo: 'removed-repo' });
    await plantOld('R-809', 'docs/research/ok', { repo: 'old-name' }); // the same topic under the name the repository had before it was renamed
    await plantOld('R-810', 'docs/research/other-two', { repo: 'removed-repo', origin: 'person' }); // a person's record the old import wrote over
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    for (const id of ['R-808', 'R-809', 'R-810']) expect(await node(id), id).toMatchObject({ ...BLANK, notShown: NOT_SHOWN.repositoryGone });
    await invariant('after the sync', { ...OK_CTX, configured: ['acme-app'] });
    await nowhere();
    // a rename: the same folder under a new name; the records of the old name are blanked, the new name's are read
    await S.close();
    S = null;
    await plantOld('R-811', 'docs/research/ok');
    S = await start(config(R.dir, { repos: [{ name: 'acme-app-renamed', path: R.dir }] }));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    expect(await node('R-811')).toMatchObject({ ...BLANK, notShown: NOT_SHOWN.repositoryGone });
    await invariant('after the rename', { ...OK_CTX, configured: ['acme-app-renamed'] });
    await nowhere();
  }, 240_000);

  it('c: the import cannot run (the repository folder is missing, the reference branch is missing): old text is blanked, and the import runs again when it can', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    await invariant('first sync', OK_CTX);
    await S.close();
    S = null;
    // the repository folder is gone from the machine
    await leakIntoAll();
    await plantOld('R-801', 'docs/research/gone-topic');
    S = await start(config(R.dir, { repos: [{ name: 'acme-app', path: `${R.dir}-missing` }] }));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import skipped/);
    for (const id of (await g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL RETURN r.id AS id`)).map((r) => String(r['id']))) expect(await node(id), id).toMatchObject({ ...BLANK, notShown: NOT_SHOWN.importNotRun });
    await invariant('repository folder missing', { ...OK_CTX, runnable: false });
    await nowhere();
    await S.close();
    S = null;
    // the folder is back and its tree is the very one of the first import: the stored key must not say "unchanged"
    S = await start(config(R.dir));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    expect(await node('R-801')).toMatchObject({ ...BLANK, gone: true });
    expect((await g.cypher(`MATCH (r:Research {path: 'docs/research/ok'}) RETURN r.title AS t`))[0]!['t']).toBe('Fine research');
    await invariant('folder back', OK_CTX);
    await S.close();
    S = null;
    // no reference branch (and no main)
    await leakIntoAll();
    R.git('branch', '-m', 'integrate/0.8.0', 'trunk');
    R.git('branch', '-D', 'main'); // the import falls back to main
    S = await start(config(R.dir));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import skipped/);
    for (const id of (await g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL RETURN r.id AS id`)).map((r) => String(r['id']))) expect(await node(id), id).toMatchObject({ ...BLANK, notShown: NOT_SHOWN.importNotRun });
    await invariant('no reference branch', { ...OK_CTX, runnable: false });
    await nowhere();
  }, 240_000);

  it('research does not depend on the features: a registry that cannot be read leaves research read and proven', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    R.commit('chore: the registry is gone', { [MANIFEST_PATH]: null });
    const line = await S.srv.jobs.syncNow();
    expect(line).toMatch(/registry import skipped/);
    expect(line).toMatch(/research: unchanged|research import from/);
    expect(await titleOf('docs/research/ok')).toBe('Fine research');
    await invariant('registry gone', OK_CTX);
    await nowhere();
  }, 240_000);

  it('the gate version is part of the key: a rule change re-judges a repository that did not change', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    await leakIntoAll();
    expect(await S.srv.jobs.syncNow(), 'nothing changed: nothing runs, and nothing is blanked either').not.toMatch(/research import from/);
    // the key an older gate stored
    await g.cypher(`MATCH (r:Repository) SET r.researchKey = replace(r.researchKey, '|g${GATE_PROOF_PREFIX.split('.')[1]}|', '|g0|'), r.researchRead = null`);
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    for (const id of (await g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL RETURN r.id AS id`)).map((r) => String(r['id']))) expect((await node(id))['summary'], id).not.toContain(M);
    await invariant('gate version', OK_CTX);
    await nowhere();
  }, 240_000);

  it('the unchanged sync is a cheap check that still blanks a stale record, and a forced second import changes nothing', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    await plantOld('R-820', 'docs/research/stale-topic', { edges: false });
    expect(await S.srv.jobs.syncNow()).toMatch(/research: unchanged/);
    expect(await node('R-820')).toMatchObject({ ...BLANK, title: 'stale-topic' });
    await invariant('unchanged sync', OK_CTX);
    // forced imports: the same rows and the same export, twice
    const a = await importRegistry(S.srv.app, { force: true });
    expect(a.unchanged).toBe(false);
    const rowsA = await rows();
    const exportA = (await exportText(g.driver)).text;
    const b = await importRegistry(S.srv.app, { force: true });
    expect(b.unchanged).toBe(false);
    expect(await rows()).toBe(rowsA);
    expect((await exportText(g.driver)).text).toBe(exportA);
    await invariant('forced imports', OK_CTX);
    await nowhere();
  }, 240_000);
});

// ───────────────────────── round 5: the blank must heal (M-A of the fourth review) ─────────────────────────

const key = async (): Promise<string | null> => ((await g.cypher(`MATCH (r:Repository) WHERE r.researchKey IS NOT NULL RETURN r.researchKey AS k`))[0]?.['k'] ?? null) as string | null;
const titleOf = async (path: string): Promise<string> => String((await g.cypher(`MATCH (r:Research {path: $p}) RETURN r.title AS t`, { p: path }))[0]?.['t']);
const OK_CTX: BlankContext = { configured: ['acme-app'], runnable: true, topics: ['docs/research/ok', 'docs/research/second'] };

describe('M-A: research that is blank comes back by itself', () => {
  it('1: a git failure while the files are read does not write the key: the records say the read failed and the next sync reads again', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    R.commit('docs: a new topic', { 'docs/research/new-topic/README.md': '# New\n\nA new finding.\n' });
    const spy = vi.spyOn(GitRepo.prototype, 'treeEntries').mockRejectedValueOnce(new GitError('timeout', 'git did not answer'));
    const line = await importIfChanged(S.srv.app);
    spy.mockRestore();
    expect(line).toMatch(/research import from/);
    expect(await node('R-001')).toMatchObject({ summary: '', bad: [], issues: [], links: 0, notShown: NOT_SHOWN.readFailed }); // the date is git's, not the file's
    expect(await key(), 'no key: the next sync imports again').toBeNull();
    await invariant('after the failed read');
    expect(await S.srv.jobs.syncNow(), 'git is healthy again: the import runs, it does not say unchanged').toMatch(/research import from/);
    expect(await titleOf('docs/research/ok')).toBe('Fine research');
    expect(await key()).not.toBeNull();
    await invariant('healed', { ...OK_CTX, topics: [...OK_CTX.topics, 'docs/research/new-topic'] });
  }, 240_000);

  it('2: the research repository folder is away for one sync while a second repository is configured: nothing falls through, and it comes back', async () => {
    R = repoWith();
    const other = repoWith({ 'docs/research/elsewhere/README.md': '# Elsewhere\n\nAnother repository.\n' });
    const two = (dir: string): Record<string, unknown> => config(dir, { repos: [{ name: 'acme-app', path: dir }, { name: 'other', path: other.dir }] });
    S = await start(two(R.dir));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from acme-app/);
    await S.close();
    S = await start(two(`${R.dir}-away`));
    expect(await S.srv.jobs.syncNow(), 'the research repository is away: the import cannot run, it does not import the other one').toMatch(/research import skipped/);
    expect(await key(), 'every key is dropped').toBeNull();
    await invariant('away', { configured: ['acme-app', 'other'], runnable: false, topics: OK_CTX.topics });
    await S.close();
    S = await start(two(R.dir));
    expect(await S.srv.jobs.syncNow(), 'the folder is back with the very tree of the first import').toMatch(/research import from acme-app/);
    expect(await titleOf('docs/research/ok')).toBe('Fine research');
    expect(await titleOf('docs/research/second')).toBe('Second');
    await invariant('back', { configured: ['acme-app', 'other'], runnable: true, topics: OK_CTX.topics });
    expect((await g.cypher(`MATCH (r:Research {path: 'docs/research/elsewhere'}) RETURN count(r) AS c`))[0]!['c']).toEqual(0);
  }, 240_000);

  it('3: a sweep that blanks a record proven by another import drops the key, so the next sync reads again', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    // what a sweep that read its proof before an import committed leaves behind: records proven by a proof that is not the repository's
    await g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL SET r.readKey = '6.2.0000000000000000'`);
    expect(await S.srv.jobs.syncNow(), 'the sweep blanks them and drops the key').toMatch(/research: unchanged/);
    expect(await node('R-001')).toMatchObject({ ...BLANK });
    expect(await key()).toBeNull();
    expect(await S.srv.jobs.syncNow(), 'the next sync imports and the text is back').toMatch(/research import from/);
    expect(await titleOf('docs/research/ok')).toBe('Fine research');
    await invariant('healed', OK_CTX);
  }, 240_000);

  it('a rev-parse that times out is "could not tell": nothing is blanked and the key stays', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    const before = await key();
    const orig = GitRepo.prototype.tryRun;
    let fail = true;
    const spy = vi.spyOn(GitRepo.prototype, 'tryRun').mockImplementation(function (this: GitRepo, args, o) {
      if (fail && args[0] === 'rev-parse') throw new GitError('timeout', 'git did not answer');
      return orig.call(this, args, o);
    });
    const line = await importIfChanged(S.srv.app);
    fail = false;
    spy.mockRestore();
    expect(line).toMatch(/research import failed/);
    expect(await titleOf('docs/research/ok'), 'proven text is kept').toBe('Fine research');
    expect(await key()).toBe(before);
    await invariant('after the timeout', OK_CTX);
  }, 240_000);

  it('m-5: a REAL rename (an import under the old name first, then the same tree under a new name): the old name\'s records are blanked, the new name\'s are read', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from acme-app/);
    await S.close();
    S = await start(config(R.dir, { repos: [{ name: 'web2', path: R.dir }] }));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from web2/);
    const old = await g.cypher(`MATCH (r:Research {repo: 'acme-app'}) RETURN r.id AS id`);
    expect(old.length).toBe(2);
    for (const r of old) expect(await node(String(r['id'])), String(r['id'])).toMatchObject({ ...BLANK, notShown: NOT_SHOWN.repositoryGone });
    expect((await g.cypher(`MATCH (r:Research {repo: 'web2'}) WHERE r.notShown IS NULL RETURN count(r) AS c`))[0]!['c']).toEqual(2);
    await invariant('after the rename', { ...OK_CTX, configured: ['web2'] });
  }, 240_000);

  it('m-1: what the import is about to store is judged too: a secret that only the joined summary or a decoded front matter value holds is withheld', async () => {
    R = repoWith({
      'docs/research/joined/README.md': '# Joined\n\nThe staging database password\nis Qm7xK2pL9vRt and the user is app.\n',
      'docs/research/front/README.md': '---\nabout:\n  - "\\x70assword: Qm7xK2pL9vRt"\n---\n# Front\n\nA fine finding about layouts.\n',
    });
    S = await start(config(R.dir));
    expect(await S.srv.jobs.syncNow()).toMatch(/research import from/);
    for (const topic of ['joined', 'front']) {
      const row = (await g.cypher(`MATCH (r:Research {path: $p}) RETURN r.summary AS s, r.notShown AS n, r.badAbout AS b, r.title AS t`, { p: `docs/research/${topic}` }))[0]!;
      expect(row, topic).toMatchObject({ s: '', n: NOT_SHOWN.withheld, b: [], t: topic });
    }
    expect((await g.cypher(`MATCH (r:Research {path: 'docs/research/ok'}) RETURN r.notShown AS n`))[0]!['n']).toBeNull();
    await invariant('derived fields', { ...OK_CTX, topics: [...OK_CTX.topics, 'docs/research/joined', 'docs/research/front'] });
  }, 240_000);

  it('m-8: a blanked record drops the replacement its text named (the SUPERSEDED_BY edge) and the state it gave', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    await plantOld('R-830', 'docs/research/replaced-long-ago');
    await g.cypher(`MATCH (r:Research {id: 'R-830'}), (o:Research {path: 'docs/research/ok'}) CREATE (r)-[:SUPERSEDED_BY {source: 'readme'}]->(o) SET r.state = 'superseded'`);
    expect(await S.srv.jobs.syncNow()).toMatch(/research: unchanged/);
    expect(await node('R-830')).toMatchObject({ ...BLANK, title: 'replaced-long-ago' });
    const row = (await g.cypher(`MATCH (r:Research {id: 'R-830'}) OPTIONAL MATCH (r)-[e:SUPERSEDED_BY]->() RETURN r.state AS s, count(e) AS c`))[0]!;
    expect(row).toMatchObject({ s: 'current', c: 0 });
    await invariant('superseded', OK_CTX);
  }, 240_000);

  it('m-7: a rule change (a proof of another gate version) followed by an import that FAILS: what the older rules let through is blanked, not kept', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    // the graph as an older version of the gate left it: proofs of another version, and text the older rules let through
    const old = '5.1.0123456789abcdef'; // import version 5, gate version 1: not this version's prefix
    await g.cypher(`MATCH (r:Repository) WHERE r.researchRead IS NOT NULL SET r.researchRead = $old`, { old });
    await g.cypher(`MATCH (r:Research) WHERE r.readme IS NOT NULL SET r.readKey = $old, r.summary = $s`, { old, s: `Password: ${M} for the dev database` });
    const orig = GitRepo.prototype.tryRun;
    const spy = vi.spyOn(GitRepo.prototype, 'tryRun').mockImplementation(function (this: GitRepo, args, o) {
      if (args[0] === 'rev-parse') throw new GitError('timeout', 'git did not answer');
      return orig.call(this, args, o);
    });
    const line = await importIfChanged(S.srv.app);
    spy.mockRestore();
    expect(line).toMatch(/research import failed/);
    for (const id of ['R-001', 'R-002']) expect(await node(id), id).toMatchObject({ ...BLANK });
    expect(JSON.stringify(await g.cypher(`MATCH (r:Research) RETURN r.summary AS s`))).not.toContain(M);
    expect(await S.srv.jobs.syncNow(), 'git answers again: the import reads the files and the text is back').toMatch(/research import from/);
    await invariant('after a bump and a failed import', OK_CTX);
  }, 240_000);

  it('N-3: a record of a configured repository with text and no proof, under a current key, is blanked AND the key is dropped, so it comes back', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    await g.cypher(`MATCH (r:Research {path: 'docs/research/ok'}) SET r.readKey = null`);
    expect(await S.srv.jobs.syncNow()).toMatch(/research: unchanged/);
    expect(await key(), 'the key went with the blank').toBeNull();
    expect(await S.srv.jobs.syncNow(), 'the next sync imports and the text is back').toMatch(/research import from/);
    expect(await titleOf('docs/research/ok')).toBe('Fine research');
    expect(await S.srv.jobs.syncNow(), 'and it settles: nothing changes, the key stays').toMatch(/research: unchanged/);
    expect(await key()).not.toBeNull();
    await invariant('N-3', OK_CTX);
  }, 240_000);

  it('the lock: an import of a new tip waits for a sweep that holds the repository node open, and nothing is blank afterwards', async () => {
    R = repoWith();
    S = await start(config(R.dir));
    await S.srv.jobs.syncNow();
    const session = g.driver.session();
    const tx = session.beginTransaction();
    await tx.run(`MATCH (r:Repository {id: 'acme-app'}) SET r.name = r.name`); // what sweepWithoutImport does first
    R.commit('docs: more', { 'docs/research/third/README.md': '# Third\n\nA third finding.\n' });
    let done = false;
    const imp = importIfChanged(S.srv.app).then((x) => {
      done = true;
      return x;
    });
    await new Promise((r) => setTimeout(r, 2500));
    expect(done, 'the import waits for the lock').toBe(false);
    await tx.commit();
    await session.close();
    expect(await imp).toMatch(/research import from/);
    expect(await titleOf('docs/research/third')).toBe('Third');
    await invariant('after the lock', { ...OK_CTX, topics: [...OK_CTX.topics, 'docs/research/third'] });
  }, 240_000);
});
