// An agent program over the typed client: read a work item once, record its checks, a report and the hand-back in one
// run, and print only a short summary (the reads never pass through the model). Run from the tracker folder:
//
//   DRAGSILK_BY=agent-7 node examples/typed-client/finish-work.ts acme-app-login
//
// DRAGSILK_URL picks another server (default http://127.0.0.1:4600). The function finishWork() uses only the client;
// the lines at the bottom that read the command line and the environment are this example's, and are Node's.
import { tracker, TrackerRefused, type Tracker } from '../../src/client/tracker.gen.ts';

export async function finishWork(t: Tracker, slug: string, checks: [name: string, result: 'pass' | 'fail' | 'not-run', note: string][]): Promise<string> {
  const work = await t.context({ id: slug });
  const item = work.lines.find((l) => l.kind === 'item');
  for (const [name, result, note] of checks) await t.recordCheck({ id: slug, name, result, note });
  const failed = checks.filter(([, r]) => r !== 'pass').map(([n]) => n);
  await t.addNote({ id: slug, section: 'report', text: `Checks: ${checks.length - failed.length} of ${checks.length} pass${failed.length ? `; not passing: ${failed.join(', ')}` : ''}.` });
  await t.setStage({ id: slug, stage: 'review', state: 'waiting', on: 'agent' });
  await t.handBack({ id: slug, summary: `${slug}: ${failed.length ? `${failed.length} checks not passing` : 'all checks pass'}` });
  return `${slug}${item ? ` (${item.id})` : ''}: ${t.applied} writes in run ${t.run}`;
}

if (import.meta.main) {
  const slug = process.argv[2];
  if (!slug) {
    console.error('usage: node examples/typed-client/finish-work.ts <work slug>');
    process.exit(64);
  }
  const t = tracker({ by: process.env['DRAGSILK_BY'] ?? 'agent-7', ...(process.env['DRAGSILK_URL'] ? { url: process.env['DRAGSILK_URL'] } : {}) });
  try {
    console.log(await finishWork(t, slug, [
      ['typecheck', 'pass', 'pnpm typecheck; rc=0'],
      ['unit tests', 'pass', 'pnpm exec vitest run test/client; rc=0'],
    ]));
  } catch (e) {
    if (e instanceof TrackerRefused) console.error(`refused (${e.code}) after ${e.applied} writes: ${e.message}`);
    else console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
