// The health-check lines of "work state from facts" (item I-087): every place where what a person or an agent typed on a work item
// (stage, state, waiting note, next step, an item's status) disagrees with what git and the tracker's own log prove. Each line names the
// command that clears it. Read only: nothing here changes a typed field (only the sync does, in one case: src/sync/auto-release.ts).
import { clean, shq } from '../git/safe.ts';
import { broughtInWords, dayWords, idleWords } from '../lib/work-facts.ts';
import { releaseCandidates } from '../sync/auto-release.ts';
import { DOCTOR_WHY, registerDoctorList } from './doctor.ts';
import { isDoneWork, loadFacts, stageIndex } from './work-facts.ts';
import { STAGES } from './work.ts';
import { loadTurns, replyHours } from './turns.ts';
import { turnTime } from '../lib/turns.ts';

const MAX = 200;
const MERGED_AT = STAGES.indexOf('merged');
const OPEN = (w: { archived: boolean; state: string }): boolean => !w.archived && w.state !== 'dropped' && w.state !== 'done';

DOCTOR_WHY['work-merged-stage-behind'] = 'All of its commits are merged (none is left outside a release or integration branch), yet the stage still says it is not merged. Set the stage, or say that more is owed (a multi-part work item is fine); the acknowledgement lapses when a new commit names the work.';
DOCTOR_WHY['work-idle'] = 'A work item that is running, or waiting on an agent, with no activity by an agent (claim, stage, note, check, evidence, review, handback) and no commit with its Work: trailer for longer than work_idle_hours (default 3). Nobody is on it, so the page says "waiting on an agent" for nothing. Say what is true: set it running again, waiting on a machine or the owner, paused, queued (nobody assigned), or done.';
DOCTOR_WHY['work-stale-words'] = 'A next-step or waiting note names a decision that was answered, or an item or work item that is done, since the note was written. A new note clears it.';
DOCTOR_WHY['release-tag-not-closed'] = 'The tag of a release exists in the repository and the release record is not closed. Only the owner closes a release (in the page); no agent has a command for it.';
DOCTOR_WHY['work-will-release'] = 'Information only: the work the sync sets to stage released and state done at its next run, because every commit that names it is in a release tag of its own release (no prerelease tag). Switch it off with the setting auto_release: false; the owner can undo each one in History.';
DOCTOR_WHY['item-all-work-done'] = 'Every work item of the item is done (merged or released) and the item is still planned or in progress. Set it by hand: an item may need more work items, so the tracker never does it.';

registerDoctorList(async ({ app, tx }) => {
  const { facts, works } = await loadFacts(app, tx);
  const lines = [...facts.values()].flatMap((f) => {
    const w = works.get(f.id)!;
    if (!OPEN(w) || stageIndex(w.stage) >= MERGED_AT || f.commits === 0 || f.mergedInto.length === 0 || f.unmerged > 0 || f.owed !== null) return [];
    return [{ id: w.id, text: `${w.id} is at stage ${w.stage}, but all ${f.commits} commits that name it are merged into ${f.mergedInto.map((m) => `${m.branch} (${dayWords(m.at)})`).join(', ')} and none is waiting outside them${broughtInWords(f)}`, command: `dragsilk stage ${w.id} merged   (more is owed on it: dragsilk more-owed ${w.id} --reason "<what is still owed>")` }];
  });
  return { key: 'work-merged-stage-behind', title: 'Work that git shows merged while its stage says it is not', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ app, tx }) => {
  const { facts, works } = await loadFacts(app, tx);
  const lines = [...facts.values()].flatMap((f) => {
    const w = works.get(f.id)!;
    if (f.idle === null) return [];
    return [{ id: w.id, text: `${w.id} (${w.stage}, ${w.state}${w.state === 'waiting' ? ` on ${w.waitingOn}` : ''}): ${idleWords(f.idle)}; the last write or commit was ${dayWords(f.idle.since)}`, command: `dragsilk stage ${w.id} ${w.stage} --state running --note "<what is happening>"   (or --state waiting --on machine|owner --note "<what it waits for>", or --state paused --note "<why>", or --state queued --note "nobody assigned", or --state done)` }];
  });
  return { key: 'work-idle', title: 'Work that is open and has nobody on it', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ app, tx }) => {
  const { facts, works } = await loadFacts(app, tx);
  const lines = [...facts.values()].flatMap((f) =>
    f.stale.map((s) => {
      const w = works.get(f.id)!;
      return {
        id: w.id,
        text: `${w.id}: the ${s.kind === 'next' ? 'next step' : 'waiting note'} ${s.text}`,
        command: s.kind === 'next' ? `dragsilk note ${w.id} next "<what is true now>"` : `dragsilk stage ${w.id} ${w.stage} --state waiting --on agent|owner|machine --note "<what it waits for now>"   (if it no longer waits: dragsilk stage ${w.id} ${w.stage} --state running --note "<what is true now>")`,
      };
    }),
  );
  return { key: 'work-stale-words', title: 'Notes that name something already settled', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ app, tx }) => {
  const { releaseTags } = await loadFacts(app, tx);
  const lines = releaseTags.map((t) => ({
    id: t.release,
    text: `tag ${t.tag} exists in ${t.repo} since ${dayWords(t.since)}; the release ${t.release} is not closed${t.openWork > 0 ? ` (${t.openWork} of its work items are not at stage released)` : ''}`,
    command: 'the owner closes the release in the page (Roadmap); an agent has no command for it',
  }));
  return { key: 'release-tag-not-closed', title: 'Releases whose tag exists but that are not closed', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ app, tx }) => {
  const { openItems } = await loadFacts(app, tx);
  const lines = openItems.flatMap((i) => {
    const live = i.works.filter((w) => w.state !== 'dropped');
    if (live.length === 0 || !live.every((w) => isDoneWork(w))) return [];
    return [{ id: i.id, text: `item ${i.id} is ${i.status}, and every work item that builds it is done: ${clean(live.map((w) => w.id).join(', '), 160)}`, command: `dragsilk item ${shq(i.id)} --status done` }];
  });
  return { key: 'item-all-work-done', title: 'Items that are open while all of their work is done', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ app, tx }) => {
  const found = await releaseCandidates(app, tx);
  const { works } = await loadFacts(app, tx);
  const lines = found.map((c) => {
    const w = works.get(c.slug)!;
    return { id: c.slug, text: `${c.slug} (${w.stage}, ${w.state}) would be set to released, done, from tag ${c.tag}: every commit that names it is in the tag${app.config.auto_release === false ? ' (the setting auto_release is off: the sync does not do it)' : ''}`, command: 'nothing to do; the owner can undo each one in History; to stop the sync doing it, set auto_release to false in the settings' };
  });
  return { key: 'work-will-release', title: 'Work the sync will set to released', information: true, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

// Comment turns: an owner comment that no agent has answered for longer than `owner_comment_reply_hours` (default 24). Information only.
DOCTOR_WHY['owner-comment-unanswered'] = 'Information only: the owner commented on a decision, a work item waiting on him or an open bug and no agent has replied for longer than owner_comment_reply_hours (default 24). The turn is the agent\'s. A reply comment hands the turn back to the owner and clears the line.';

registerDoctorList(async ({ app, tx }) => {
  const hours = replyHours(app);
  const now = Date.now();
  const lines = (await loadTurns(tx))
    .filter((t) => t.who === 'agent' && t.cause === 'owner-comment' && t.since !== null && now - Date.parse(t.since) > hours * 3_600_000)
    .sort((a, b) => String(a.since).localeCompare(String(b.since)))
    .map((t) => ({
      id: t.id,
      text: `${t.id} (${t.kind}): the owner commented ${turnTime(t.since)} and nobody has replied for ${Math.floor((now - Date.parse(t.since!)) / 3_600_000)} h${t.commentId ? ` (${t.commentId})` : ''}`,
      command: `dragsilk comment ${t.id} "<your reply>"`,
    }));
  return { key: 'owner-comment-unanswered', title: `Owner comments with no reply for more than ${hours} hours`, information: true, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});
