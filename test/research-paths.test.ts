// I-124: `addResearch` refuses a topic folder of the research folder only where the import creates the record from a README:
// the registry repository, under ITS research_folder. Another repository (the import never reads it) and a repository whose
// research_folder is another folder are not refused for `docs/research`. Needs the test database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sendMutation } from '../src/cli/client.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { cleanup, startTestServer, type TestServer } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

let g: Graph;
let S: TestServer | null = null;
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
  await reset(g.driver, 143);
});

describe('I-124', () => {
  it('a topic path is refused only in the repository the import reads, under its own research folder', async () => {
    const main = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    const side = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    const notes = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    S = await startTestServer({ config: { repo: main.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'alpha', path: main.dir }, { name: 'side', path: side.dir }, { name: 'notes', path: notes.dir, research_folder: 'notes/research' }] } });
    const add = (title: string, location: string) => sendMutation(S!.url, 'addResearch', { title, location }, { by: 'builder' });
    const refusedImport = async (location: string) => {
      const res = await add('T', location);
      return res.kind !== 'ok' && /import creates/.test(JSON.stringify(res));
    };
    expect(await refusedImport('alpha:docs/research/future-topic')).toBe(true); // the registry repository: the import makes it
    // I-144: the refusal says what to run, and the command is in the help
    expect(JSON.stringify(await add('T', 'alpha:docs/research/future-topic/README.md'))).toMatch(/dragsilk sync/);
    expect((await add('Side', 'side:docs/research/future-topic')).kind).toBe('ok'); // a repository the import never reads
    expect(await refusedImport('notes:notes/research/future-topic')).toBe(false); // not the registry repository, its own folder
  }, 120_000);
});
