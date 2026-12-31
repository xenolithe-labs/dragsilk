// The commit contract's doctor lists (work with no commits, merges with no work, commits the tracker does not know, malformed
// trailers, the rule start, refused paths, dates out of range). Commits are core, so these are always added. Each list keeps
// the position it had in the doctor's one old list, so the order of the answer does not change.
import { resolve } from 'node:path';
import { GitRepo } from '../git/run.ts';
import { clean, isFullSha, shq } from '../git/safe.ts';
import type { App } from './core.ts';
import { repoSettings } from '../sync/git.ts';
import { contractOf } from '../profile/contract.ts';
import { MERGE_HAS_WORK } from './merge-work.ts';
import { cleanLine } from '../lib/summary.ts';
import { versionOf } from './release-names.ts';
import type { Tx } from './tx.ts';
import { SAMPLE_PROJECT } from '../install/sample.ts';
import { MAX_LINES, list, registerDoctorList, short, str } from './doctor-kit.ts';

/** An example issue id, made from the default pattern (`^BUG-[A-Za-z0-9-]{1,200}$`). */
export const EXAMPLE_ISSUE_ID = 'BUG-20261201-short-words';

/** The trailer names of the installation's repositories, one pair per distinct contract (the first repository's pair first). Never empty. */
export function trailerNames(app: App): { work: string; issue: string }[] {
  const seen = new Map<string, { work: string; issue: string }>();
  for (const r of repoSettings(app)) {
    const c = contractOf(app, r.name);
    seen.set(`${c.workTrailer}/${c.issueTrailer}`, { work: c.workTrailer, issue: c.issueTrailer });
  }
  if (seen.size === 0) {
    const c = contractOf(app, '');
    seen.set('default', { work: c.workTrailer, issue: c.issueTrailer });
  }
  return [...seen.values()];
}

const STAGES_WITH_COMMITS = ['build', 'review', 'fix', 'merged', 'combined-check', 'proof', 'owner-word', 'released'];

/**
 * For each commit (full sha), the ids of the releases that are not released and whose reference checkout (the checked-out
 * branch, `reference_checkouts[].release`) holds it. A checkout that is gone or a commit it does not know is "does not hold".
 * Read only: `git merge-base --is-ancestor` in each checkout.
 */
async function releasesHolding(app: App, tx: Tx, shas: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (shas.length === 0 || !app.config.repo) return out;
  // the settings name a release by its version (0.8.0); the graph by `<project>@<version>`: a version names the one open release that has it
  const openIds = (await tx.all(`MATCH (r:Release) WHERE coalesce(r.kind, 'release') = 'release' AND r.status <> 'released' RETURN r.id AS id`)).map((r) => str(r['id']));
  const byName = new Map<string, string[]>();
  for (const id of openIds) for (const k of new Set([id, versionOf(id)])) byName.set(k, [...(byName.get(k) ?? []), id]);
  const tips: { release: string; repo: GitRepo; tip: string }[] = [];
  for (const c of app.config.reference_checkouts) {
    const named = byName.get(c.release) ?? [];
    if (named.length !== 1) continue;
    const release = named[0]!;
    const repo = new GitRepo(c.name, resolve(app.config.repo, c.path));
    const tip = await repo.tryRun(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => null);
    if (tip && isFullSha(tip.trim())) tips.push({ release, repo, tip: tip.trim() });
  }
  for (const sha of new Set(shas)) {
    const held = new Set<string>();
    if (isFullSha(sha)) for (const t of tips) if (await t.repo.isAncestor(sha, t.tip).catch(() => false)) held.add(t.release);
    out.set(sha, [...held].sort());
  }
  return out;
}

registerDoctorList(async (e) => {
  const { tx, app } = e;
  const before = e.ruleStart === null;
  const work = trailerNames(app)[0]!.work;
  // work that was claimed after the rule started (earlier work has no trailers and never will)
  const ruleAt = (await tx.one(`MATCH (r:Repository) WHERE r.ruleStartAt IS NOT NULL RETURN toString(r.ruleStartAt) AS at ORDER BY r.name LIMIT 1`))?.['at'] ?? null;
  const noCommits = ruleAt === null ? [] : await tx.all(
    `MATCH (w:Work) WHERE w.stage IN $stages AND coalesce(w.archived, false) = false AND NOT (:Commit)-[:FOR_WORK]->(w)
       AND EXISTS { MATCH (w)-[wb:WORKED_BY]->(:Agent) WHERE wb.since >= datetime($ruleAt) }
     RETURN w.id AS id, w.stage AS stage ORDER BY w.id`,
    { stages: STAGES_WITH_COMMITS, ruleAt },
  );
  return list('work-no-commits', 'Work with no commits', { beforeRule: before }, noCommits.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} is at stage ${str(r['stage'])} and no commit names it`, command: `git commit with ${shq(`${work}: ${str(r['id'])}`)} (the commit hook, when it is installed, only checks the message: it does not write the line)` })));
}, 0);

registerDoctorList(async (e) => {
  const { tx, app } = e;
  const before = e.ruleStart === null;
  const mergedNoWork = await tx.all(
    `MATCH (c:Commit) WHERE c.merge = true AND c.underRule = true AND size(c.mergedInto) > 0 AND NOT ${MERGE_HAS_WORK}
       AND NOT EXISTS { MATCH (:Judgement {kind: 'merge-work', repo: c.repo, sha: c.sha}) }
     RETURN c.sha AS sha, c.repo AS repo, c.mergeBranch AS branch, c.mergedInto AS into, c.subject AS subject ORDER BY c.at DESC`,
  );
  const firstRepo = repoSettings(app)[0]?.name ?? null;
  return list('merged-no-work', 'Merged branches with no work item', { beforeRule: before }, mergedNoWork.map((r) => ({ id: short(r['sha']), text: `${short(r['sha'])} merged ${str(r['branch']) || 'a branch'} into ${(r['into'] as string[]).join(', ')}: ${str(r['subject'])}`, command: `dragsilk link-merge ${short(r['sha'])} <work-slug>${str(r['repo']) !== '' && str(r['repo']) !== firstRepo ? ` --repo ${shq(r['repo'])}` : ''} --reason "<why this merge belongs to it>"  (or, for a plain integration merge: dragsilk link-merge ${short(r['sha'])} --none --reason "<why>")` })));
}, 1);

registerDoctorList(async (e) => {
  const { tx, app } = e;
  const before = e.ruleStart === null;
  const notSeen = await tx.all(
    `MATCH (c:Commit)
     OPTIONAL MATCH (c)-[:FOR_WORK]->(w:Work)
     WITH c, w, [bid IN c.bugIds WHERE c.repo <> $sample AND NOT EXISTS { MATCH (:Bug {id: bid}) }] AS unknownBugs
     WHERE c.underRule = true AND ((c.workSlug IS NOT NULL AND w IS NULL) OR size(unknownBugs) > 0)
     RETURN c.sha AS sha, c.workSlug AS work, c.subject AS subject, CASE WHEN w IS NULL THEN true ELSE false END AS workUnknown, unknownBugs ORDER BY c.at DESC`,
    // the sample project's commits name its made-up bug; when a real project holds the bug source the bug is not read, and that is not a fault of the user's records
    { sample: SAMPLE_PROJECT },
  );
  // B2 (FX-E): the release on the create line is the one release, not released, whose reference checkout holds the commit.
  const holders = await releasesHolding(app, tx, notSeen.slice(0, MAX_LINES).filter((r) => r['workUnknown'] === true && str(r['work']) !== '').map((r) => str(r['sha'])));
  return list('commits-not-seen', 'Commits that name work or a bug the tracker does not know', { beforeRule: before }, notSeen.map((r) => {
    const what = [r['workUnknown'] === true && r['work'] ? `work "${str(r['work'])}"` : '', ...((r['unknownBugs'] as string[]) ?? []).map((b) => `bug ${b}`)].filter(Boolean).join(', ');
    const slug = str(r['work']);
    const unknownWork = r['workUnknown'] === true && slug !== '';
    const held = holders.get(str(r['sha'])) ?? [];
    const release = held.length === 1 ? held[0]! : null;
    const make = unknownWork && release ? { id: slug, title: slug.replace(/-+/g, ' '), release, summary: cleanLine(`Made from the commit that names it (${short(r['sha'])}): ${str(r['subject'])}`) } : null;
    const choice = held.length === 0 ? "no unreleased release's branch holds this commit" : `${held.join(' and ')} all hold this commit`;
    return {
      id: short(r['sha']),
      text: `${short(r['sha'])} names ${what}${unknownWork && !make ? ` (the release is the owner's to choose: ${choice})` : ''}`,
      command: make ? `dragsilk new work ${shq(make.id)} --title ${shq(make.title)} --summary ${shq(make.summary)} --release ${shq(make.release)}` : unknownWork ? `dragsilk new work ${shq(slug)} --title ${shq(slug)} --summary "<what it is, in a line>" --item I-… (the release is the owner's to choose: ${choice})` : 'fix the Bug: trailer, or run dragsilk sync once the bug file is in a checkout',
      createWork: make,
    };
  }));
}, 3);

registerDoctorList(async (e) => {
  const { tx, app } = e;
  const before = e.ruleStart === null;
  const forms = trailerNames(app).map((n) => `${n.work}: <slug>, ${n.issue}: ${EXAMPLE_ISSUE_ID} or ${n.issue}: none (reason)`).join(' | ');
  const malformed = await tx.all(`MATCH (c:Commit) WHERE c.underRule = true AND size(c.malformed) > 0 RETURN c.sha AS sha, c.malformed AS why, c.subject AS subject ORDER BY c.at DESC`);
  return list('malformed-trailers', 'Malformed trailers after the commit rule started', { beforeRule: before }, malformed.map((r) => ({ id: short(r['sha']), text: `${short(r['sha'])} "${str(r['subject'])}": ${(r['why'] as string[]).join('; ')}`, command: `fix the message before it is merged (${forms})` })));
}, 4);

registerDoctorList(async (e) => {
  const { tx } = e;
  const ruleProblems = await tx.all(`MATCH (r:Repository) WHERE r.ruleProblem IS NOT NULL RETURN r.name AS repo, r.ruleProblem AS why ORDER BY r.name`);
  return list('rule-start-problem', 'The commit rule start could not be read cleanly', {}, ruleProblems.map((r) => ({ id: str(r['repo']), text: `${str(r['repo'])}: ${clean(r['why'], 200)}`, command: null })));
}, 5);

registerDoctorList(async (e) => {
  const { tx } = e;
  const refused = await tx.all(`MATCH (r:Repository) WHERE coalesce(r.refusedPaths, 0) > 0 OR coalesce(r.skippedRefs, 0) > 0 RETURN r.name AS repo, coalesce(r.refusedPaths, 0) AS paths, coalesce(r.skippedRefs, 0) AS refs ORDER BY r.name`);
  return list('refused-paths', 'Paths or branch names the sync refused', { information: true }, refused.map((r) => ({ id: str(r['repo']), text: `${str(r['repo'])}: ${Number(r['paths'])} paths and ${Number(r['refs'])} branch or tag names were not linked (an absolute path, .., a control character, a name git tools would take for an option)`, command: null })));
}, 6);

registerDoctorList(async (e) => {
  const { tx } = e;
  const badDate = await tx.all(`MATCH (c:Commit) WHERE c.dateBad = true RETURN c.sha AS sha, c.repo AS repo, c.subject AS subject ORDER BY c.sha`);
  return list('commit-date-out-of-range', 'Commits whose date is outside the range a date can hold', { information: true }, badDate.map((r) => ({ id: short(r['sha']), text: `${str(r['repo'])} ${short(r['sha'])} has a committer date the tracker cannot store: it is kept with no date ("${clean(r["subject"], 120)}")`, command: null })));
}, 10);
