// The bug lists of the doctor. They are added only when the bugs source is configured (no `repo`, no bug lists). Each list keeps
// the position it had in the doctor's one old list, so the order of the answer does not change.
import { bugReadConfigOf, bugsFolderOf, bugsRequirePictures, listCheckouts } from '../lib/bugs.ts';
import { stat } from 'node:fs/promises';
import { shq } from '../git/safe.ts';
import { sourceConfigured } from '../sources/configured.ts';
import type { DoctorMaker } from '../sources/types.ts';
import { list, registerDoctorList, short, str } from './doctor-kit.ts';

async function isFolder(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** Register a bug list at its position; it answers null (no list) when the bugs source is not configured. */
function bugList(m: DoctorMaker, pos: number): void {
  registerDoctorList(async (e) => (sourceConfigured(e.app, 'bugs') ? m(e) : null), pos);
}

bugList(async (e) => {
  const { tx } = e;
  const before = e.ruleStart === null;
  const fixedNoFix = await tx.all(
    `MATCH (b:Bug)-[:OBSERVED_AT]->(o:Commit) WHERE b.status = 'fixed' AND coalesce(b.gone, false) = false AND o.underRule = true AND NOT (:Commit)-[:FIXES]->(b) RETURN b.id AS id, b.title AS title ORDER BY b.id`,
  );
  return list('fixed-no-fix-commit', 'Fixed bugs with no fix commit', { beforeRule: before }, fixedNoFix.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} is fixed and no commit says so: ${str(r['title'])}`, command: `git commit -m 'fix: …' with ${shq(`Bug: ${str(r['id'])}`)}, or put the commit in the bug file's fixed_in` })));
}, 2);

bugList(async (e) => {
  const { tx, app } = e;
  if (!bugsRequirePictures(app)) return null; // the project does not ask for pictures (`sources.bugs.require_pictures`)
  const notOnScreen = app.config.not_on_screen_areas ?? [];
  const noPicture = await tx.all(
    `MATCH (b:Bug) WHERE b.status = 'open' AND coalesce(b.gone, false) = false AND b.effectiveSeverity IN ['blocker', 'major'] AND b.kind = 'product'
       AND NOT coalesce(b.area, '') IN $notOnScreen AND NOT EXISTS { MATCH (e:Evidence {kind: 'picture'})-[:SHOWS]->(b) }
     RETURN b.id AS id, b.title AS title, b.effectiveSeverity AS severity ORDER BY b.effectiveSeverity, b.id`,
    { notOnScreen },
  );
  return list('no-picture', 'Open blocker or major bugs about something on screen with no picture', {}, noPicture.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} (${str(r['severity'])}): ${str(r['title'])}`, command: `dragsilk evidence ${shq(r['id'])} <file> --before` })));
}, 7);

bugList(async (e) => {
  // the configured folder exists in no checkout: a wrong `sources.bugs.path`, or no bug written yet
  const cfg = bugReadConfigOf(e.app);
  const folder = bugsFolderOf(cfg);
  if (folder.problem === null) {
    for (const co of await listCheckouts(cfg)) if (await isFolder(co.dir)) return list('bugs-folder-missing', 'The bug folder is in no checkout', { information: true }, []);
  }
  const where = cfg.repo ?? '(no repository)';
  return list('bugs-folder-missing', 'The bug folder is in no checkout', { information: true }, [
    { id: null, text: folder.problem ?? `${folder.path} is in no checkout of ${where} (the main checkout, the reference checkouts and the worktrees)`, command: `set sources.bugs.path in the project profile, or add the folder ${folder.path} with a bug file` },
  ]);
}, 12);

bugList(async (e) => {
  const { tx } = e;
  const bulkFix = await tx.all(`MATCH (c:Commit {bulk: true})-[:FIXES]->(b:Bug) RETURN c.sha AS sha, c.filesChanged AS n, b.id AS bug ORDER BY c.at DESC`);
  return list('bulk-fix', 'Fix commits too big to link their files', {}, bulkFix.map((r) => ({ id: str(r['bug']), text: `fix commit ${short(r['sha'])} changed ${Number(r['n'])} files and has no file links`, command: `dragsilk bug-file ${shq(r['bug'])} <path> --confirmed` })));
}, 8);

bugList(async (e) => {
  const { tx } = e;
  const fixNoSuspect = await tx.all(
    `MATCH (c:Commit)-[:FIXES]->(b:Bug)
     WHERE c.bulk = false AND EXISTS { (c)-[:CHANGES]->(:File) } AND EXISTS { (b)-[:ABOUT_FILE {source: 'bug-text'}]->(:File) }
       AND NOT EXISTS { (c)-[:CHANGES]->(:File)<-[:ABOUT_FILE {source: 'bug-text'}]-(b) }
     RETURN c.sha AS sha, b.id AS bug ORDER BY b.id`,
  );
  return list('fix-other-files', 'Fix commits that touched none of the files their bug names', { information: true }, fixNoSuspect.map((r) => ({ id: str(r['bug']), text: `fix ${short(r['sha'])} for ${str(r['bug'])} changed other files than the bug names (maybe the trailer names the wrong bug)`, command: null })));
}, 9);

bugList(async (e) => {
  const { tx } = e;
  const bulkImport = await tx.all(`MATCH (b:Bug)-[o:OBSERVED_AT]->(:Commit) WHERE o.bulkImport = true RETURN count(b) AS n`);
  const nBulk = Number(bulkImport[0]?.['n'] ?? 0);
  return list('bulk-bug-import', 'Bugs logged in a bulk import commit', { information: true }, nBulk > 0 ? [{ id: null, text: `${nBulk} bugs were first committed in a bulk import: their observed-at commit may be newer than the bug`, command: null }] : []);
}, 11);
