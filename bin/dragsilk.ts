#!/usr/bin/env node
// track: the command line tool of the tracker (the contract is PROTOCOL.md). Every command goes through
// POST /graphql of the tracker server; a write that cannot reach it waits in outbox/calls.jsonl (src/cli/outbox.ts).
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { stringify } from 'yaml';
import { reposOf } from '../src/config.ts';
import { loadInstallation } from '../src/profile/load.ts';
import { findProjectHint, qualifyRelease, type ProjectHint } from '../src/cli/project-hint.ts';
import { assertNotWatched, homeIdOf, LIVE_NEO4J_URI, parseEnv, repoRoot } from '../src/env.ts';
import { checkoutId } from '../src/lib/bugs.ts';
import { LONG_WAIT_MS, NotReachable, WAIT_MS, findServer, runQuery } from '../src/cli/client.ts';
import { runWait, WAIT_DEFAULTS } from '../src/cli/wait.ts';
import { sendMutation } from '../src/cli/client.ts';
import { idKind, SHA_RE } from '../src/git/patterns.ts';
import { pathProblem } from '../src/git/safe.ts';
import { PORT_MIN } from '../src/config.ts';
import { guardOutput } from '../src/cli/terminal.ts';
import { helpOf, unknownCommandText } from '../src/cli/help.ts';
import { hasPrivate, loadPrivate, notInThisBuild, type PrivateModule } from '../src/lib/private-module.ts';
import { Tracker, TrackError, Unreachable, Usage, type WriteSpec } from '../src/cli/tracker.ts';
import { newClientKey, refToken } from '../src/cli/outbox.ts';
import { kindOfFile, safeName } from '../src/server/files.ts';
import { CHECK_RESULTS, ITEM_STATUSES, NOTE_KINDS, NOTE_SECTION, REVIEW_KINDS, SEVERITIES, STAGES, STATES, WAITING_ON, type NoteKind } from '../src/lib/types.ts';
import { bugsText, parseSince, reportText, runsText, runText, splitRun } from '../src/cli/runs-format.ts';
import type { BugsFoundBy, Report } from '../src/runs/report.ts';
import type { RunPage, RunsList } from '../src/runs/read.ts';
import { extractRaw } from '../src/runs/raw.ts';
import { evidenceSourceProblem, MAX_EVIDENCE_BYTES } from '../src/lib/evidence-source.ts';
import { agentNameProblem, OWNER_BY_COMMENT } from '../src/lib/names.ts';
import { answeredWords } from '../src/lib/turns.ts';
import { parseRecChanges, recChangeWords } from '../src/lib/decision-rec.ts';
import { activityWords, dayWords, idleWords, mergedWords, type WorkFacts } from '../src/lib/work-facts.ts';
import { findCommand, primeCommand } from '../src/cli/context-read.ts';
import { cmdDepends, cmdReady, DEPENDS_USAGE, READY_USAGE } from '../src/cli/work-deps.ts';
import { cmdExtracted, EXTRACTED_USAGE } from '../src/cli/extracted.ts';

/** A word that is no command: answered with one line (see unknownCommandText), not the whole help. */
class UnknownCommand extends Usage {}

// nothing from git, a bug file, a comment or a path reaches the terminal with an escape sequence in it (M3)
guardOutput(process.stdout);
guardOutput(process.stderr);

/** The reason a `dragsilk sync` command line is wrong, or null. Does not touch the environment. */
function syncArgsProblem(argv: string[]): string | null {
  try {
    syncArgs(argv);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** `dragsilk sync --quiet` is run by a git hook: whatever is wrong with its settings, it says one line and exits 0 (contract P10). Only a wrong command line is 64. */
const QUIET_SYNC = process.argv[2] === 'sync' && process.argv.slice(3).includes('--quiet');

const env = ((): ReturnType<typeof parseEnv> => {
  try {
    return parseEnv(process.env);
  } catch (e) {
    // a plain line, not a stack: the usual cause is a DRAGSILK_* variable that is not allowed
    const issues = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
    const text = issues?.length ? issues.map((i) => `${i.path.map(String).join('.')}: ${i.message}`).join('; ') : e instanceof Error ? e.message : String(e);
    if (QUIET_SYNC) {
      const bad = syncArgsProblem(process.argv.slice(3));
      if (bad !== null) {
        process.stderr.write(`dragsilk: ${bad}\n`);
        process.exit(64);
      }
      process.stderr.write(`dragsilk: sync skipped (${text}); the next sync catches up\n`);
      process.exit(0);
    }
    process.stderr.write(`dragsilk: ${text}\n`);
    process.exit(1);
  }
})();

const USAGE_FULL = `dragsilk <command> ...
Agent commands:
  work <slug> --remove-stub      (remove a work item a commit made and nobody has touched; the slug is not made again)
  claim <slug> --agent <id> --model <m> --branch <b> --worktree <w> [--lease <minutes>] [--print-item]   (a lease: with DRAGSILK_SESSION set or --lease; 0 = none)
  renew <slug> [--minutes <n>]      (the lease holder extends its lease from now; any write of its session does too)
  stage <slug> <stage> [--state running|waiting|blocked|paused|queued|done|dropped] [--on owner|agent|machine] [--note "..."]      (queued: nobody is assigned yet; claim it to set it running)
  check <slug> "<name>" pass|fail|not-run [--note "..."] [--run <machine/run_id>]   (--run: the run that proves it; refused unless it agrees)
  review <slug> design|security|code|walkthrough "<verdict>" [--file <path>]
  note <slug> brief|plan|deviation|next|report|log "<text>" | --file <path>
  evidence <id> <file>... [--title "..."] [--option <key>] [--before|--after]   (--before/--after: a picture of a bug)
  option-picture <W-id> <option> <file>... [--title "..."]
  bug <slug> <BUG-id> [--picture <file>]...
  comment <id> "<text>" [--also <id>]...
  also <CM-id> <id> [--remove]      (a comment is also about another record)
  area <I-id> <package|folder/> [--remove]      (where an item is expected to touch code)
  recheck <BUG-id> <path> [--repo name]      (I re-checked this file: the comparison starts now)
  code <BUG-id|I-n|P-n|work-slug> [--json]
  bug-file <BUG-id> <path> [--repo name] [--lines A-B | --symbol fn] [--at <sha>] [--confirmed] [--remove]
  link-merge <commit> <work-slug> --reason "..." [--repo name]     (a merge with no Work: line belongs to this work item; the entry leaves dragsilk doctor)
  link-merge <commit> --none --reason "..." [--repo name]            (the merge has no work item, on purpose)
  more-owed <slug> --reason "..." | --clear      (all of its commits are merged and more is still owed on it: a multi-part work item; it lapses when a new commit names the work)
  stop-link <from> <to> --reason "..." [--at <day|time>]   (work -> item, item -> bug or W-id -> work/item/bug stopped being true: closed, not deleted; dragsilk links --stopped shows it)
  links [<id>] [--as-of <day|time>] [--stopped] [--json]    (the links that carry validity, as they were at the end of that day; read only)
${EXTRACTED_USAGE}
  research add --title "..." --location <repo-path | https://... | vault:<root>/<path>> [--about <id>]... [--summary "..."]    (prints R-001; for a web address, a vault file or a file that is not a topic folder of the research folder: a topic's record is made from its README by dragsilk sync)
  research <R-id> --also <id> | --remove <id> | --superseded-by <R-id|none>
  research check [--json]   (read only, on this computer only: for every file under the research folder of every configured repository, path, verdict (shown, withheld, denied, not a regular file, not checked), rule and line; never any text of a file)
  feature-doc <feature id> <path> --confirm | --dismiss | --remove      (a document found by text)
  ask "<question>" --summary "what the question is, in a line" --option "a=..." --option "b=..." --rec a --about <slug> [--context "..."] [--option-picture a=<file>]...
  handback <slug> --summary "..." [--report <file>]
${DEPENDS_USAGE}
${READY_USAGE}
Read (add --json to list, show and feed):
  show <id>      id = work slug, I-n, W-n, BUG-..., E-n, P-n (initiative), a release (1.0.0, backlog), a feature (login.form) or research (R-001)
                 (a work item or a bug also lists the features it touches and the research about it)
  list decisions [--turn owner|agent]      (a turn column: whose turn it is; the owner's latest comment hands it to the agent, an agent's reply hands it back)
  list work|queue|decisions|bugs [--severity S] [--open]      (queue: also the records whose turn is the agent's; work: a work item that is open and has nobody on it shows "idle <time>, nobody on it"; show <slug> has a Facts block)
  list items [--release R] [--initiative P]    in the Roadmap's order, with the initiative of each
  list comments [--about <id>] [--json]
  list features [--domain X] [--status planned|in-progress|shipped] [--edition <name>] [--search text] [--json]
  list research [--about <id>] [--state current|superseded] [--kind repo|web|vault] [--search text] [--json]
  list registry-initiatives [--json]     (the registry's initiatives and the tracker initiative each is mapped to)
  list initiatives
  list releases (order, kind, status, counts, checkout, holding bugs)
  prime <id> [--budget N] [--json]      context before work: one ranked read about a record, never longer than the budget in characters (default: setting prime_budget_chars, 1500)
  find <words...> [--limit N] [--json]  records whose id or title holds every word, any status; an id typed whole first, live before archived
Orchestrator:
  new work <slug> --title "..." --summary "what it is, in a line" --item I-n | --from BUG-...|I-...      (--release R only for work that builds no item)
  new item --title "..." --release R --summary "what it is, in a line" [--body "..."] [--context "Where it comes from: ... Why it matters: ..."]
  new initiative --title "..." --summary "what it is, in a line" [--goal "..."] [--item I-n]...
  initiative <P-n> [--title T] [--goal G] [--status active|paused|done|dropped] [--repo-slug <registry slug> | --no-repo-slug]
  feed [--all]
  ack <n>... | --all
  wait [--for decision|feed|comment|any] [--about <W-id|slug|I-id>]... [--timeout <seconds>] [--json]    run it in the background instead of polling: it ends when there is something to read
                 (exit 0 something to read, printed like feed; 2 timeout; 4 tracker unreachable; 130/143 stopped by SIGINT/SIGTERM; it never acknowledges: then run feed and ack)
  item <I-id> [--title T] [--description D | --file P] [--release R] [--initiative P-n|none] [--status S]
  (moving items between releases, release create/close/order, the order of steps and initiatives are the owner's: dragsilk ask ...)
  link <I-id> <work-slug|BUG-id|W-id>
  unlink <I-id> <work-slug|BUG-id|W-id>
  archive <id>
  restore <id>
  decision <W-id> --d D672 | --answer a --note "..."
  decision <W-id> [--question Q] [--option a=...]... [--context C | --context-file P] [--reopen]      (an edit never moves the recommendation)
  decision <W-id> --rec <option> --why "<reason>"      (change the recommendation of an OPEN decision: the old one, the day, who and the reason are kept, shown beside the options, and the owner gets a comment; refused once answered)
Test knowledge (run records: one dragsilk-run.json per run folder in the run inbox, format in docs/project-files.md, Test runs):
  runs [--since 7d|2026-12-01] [--level slice|merge|batch|release|on-demand] [--machine M] [--failed] [--unclassified] [--limit N] [--json]    runs and what they cost; --unclassified is the work list
  run <machine/runId | run id | prefix> [--json]     one run: stages with seconds and queue wait, failures with their signatures, the cause
  run raw <run> [--file <name>] [--out <folder>]     unpack the raw report files of a run on this machine (default: a new folder in the system temp area, printed); prints names and sizes, never content. They are unredacted: local use only
  run cause <run> <class> [--stage <id>] [--signature <sig>] [--bug BUG-...] [--note "..."]    why a failed run failed; class = product|test|infra-memory|infra-port|infra-container|infra-other|operator|voided|unknown
                                                    (product needs --bug, or "fixed in this branch" in --note; the tracker never makes or changes a bug)
  run cause <machine/runId> --remove [--stage <id>] [--signature <sig>]   take a cause away (also one whose run is gone)
  run void <run> --note "..."                        the record does not count (the tree changed after it, the run was narrowed by mistake)
  bugs found-by [--since 2026-12-01] [--json]        bugs by who found them (source x severity x kind) and the ones that escaped every tier
  tests report [--since 7d|2026-12-01] [--json]      what the runs, the bug files and git say about the test system; what it cannot answer yet is listed
  tests archive-raw --missing                        add the raw report to archived runs that have none, when the run is still in the inbox (it only adds)
  tests import [--rebuild --owner-word "..." [--accept-loss machine/folder,...]]    read the run inbox now (the server does it with every sync); --rebuild: check data/runs, then delete the run observations and read it again (causes stay; owner's word needed; never kept in the outbox; --accept-loss names run folders the archive lost and gives them up)
The tracker's files and the graph:
  sync [--repo <path>] [--since <sha>] [--quiet]
  export
  backup [--require-copy] [--claim]    --claim: take a backup folder that already holds backups and has no owner file (one written before owner files) for this data home, once
  outbox [--replay | --resend]    list what waits and what was set aside (with the reason); --replay sends now; --resend queues again the calls set aside because they were saved in the folder this data home had before pnpm db:adopt --moved-from
  exists <work-slug|BUG-id> [--json]
  doctor [--json]
  (exit codes of sync, exists, doctor: 0 ok/known/nothing listed, 1 failed, 3 not known, 4 tracker unreachable, 5 doctor lists something, 64 usage; wait: 0 something to read, 2 timeout, 4 unreachable, 130/143 SIGINT/SIGTERM;
   "sync --quiet" exits 0 on everything but a wrong command line)
  migrate [--from <data dir>] | migrate --keep-legacy [--from <data dir>]
  restore-graph <file> --into <bolt url> --yes-this-database [--password-file <path>] [--live-database]
  migrate-round3 schema|plan|assign [file]|retire [--dry-run]
  migrate-round4 schema|import|sync|check|remove [--dry-run] [--live-tracker-yes]   (import: features, domains, documents, research)
  set <id> [--summary "..."] [--context "Where it comes from: ... Why it matters: ..."] [--replace]   a release, initiative, item, work item or decision (--replace: change a summary a person wrote; the owner can undo it)
  info [--json] [--operations]   what an agent needs to call the GraphQL API: where, how to authenticate, the schema, every operation with an example, the rules
  mcp [--agent <name>] [--session <id>]   the MCP server for agents, on stdio (docs/mcp.md); writes are recorded as --agent, else DRAGSILK_BY
  migrate-round5 projects|check|finish|summaries|summaries-apply [--dry-run] [--out <file>] [--file <jsonl>] [--live-tracker-yes]   (projects and release names; check; the summary review file; apply the reviewed lines)
  verify
  import-seed [<data home>/seed/seed.json]
  snapshot
  help [<command>]      this text, or only the lines of one command (also: dragsilk <command> --help)`;

/** The commands that exist only for the owner's own history: they live behind src/lib/private-module.ts. */
const OWNER_ONLY = new Set(['migrate', 'migrate-round3', 'migrate-round4', 'migrate-round5', 'import-seed']);

/** The help without the owner-only commands when this build has no private module. */
const USAGE = hasPrivate()
  ? USAGE_FULL
  : USAGE_FULL.split('\n')
      .filter((l) => !/^\s*(migrate(-round\d)?|import-seed)\b/.test(l))
      .join('\n');

/** The private module, or the plain error that this build does not have it. */
async function needPrivate(command: string): Promise<PrivateModule> {
  const m = await loadPrivate();
  if (!m) throw new TrackError(notInThisBuild(command));
  return m;
}

function opts<const T extends ParseArgsOptionsConfig>(argv: string[], options: T) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new Usage((e as Error).message);
  }
}

// E1: `dragsilk code BUG | head` closes our output early: that is the reader's choice, not an error. Leave quietly (no stack trace).
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(0);
  throw e;
});

const say = (s: string): void => {
  process.stdout.write(`${s}\n`);
};

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === '') throw new Usage(`missing ${what}`);
  return v;
}

function oneOf<T extends string>(v: string, allowed: readonly T[], what: string): T {
  if (!(allowed as readonly string[]).includes(v)) throw new TrackError(`${what} "${v}" is not one of: ${allowed.join(', ')}`);
  return v as T;
}

const MAX_NOTE_FILE_BYTES = 1024 * 1024;
const GROUP_GONE = 'group is gone: use --initiative P-… (dragsilk list initiatives)';
const BUG_RE = /^BUG-[A-Za-z0-9-]+$/;
const ITEM_RE = /^I-\d{3,}$/;
const DECISION_RE = /^W\d+$/;
const EVIDENCE_RE = /^E-\d{4,}$/;
type Shape = 'item' | 'decision' | 'bug' | 'evidence' | 'work' | 'initiative';
const INITIATIVE_RE = /^P-\d{3,}$/;
const shapeOf = (id: string): Shape => (INITIATIVE_RE.test(id) ? 'initiative' : ITEM_RE.test(id) ? 'item' : DECISION_RE.test(id) ? 'decision' : BUG_RE.test(id) ? 'bug' : EVIDENCE_RE.test(id) ? 'evidence' : 'work');

let T: Tracker;

const workSpec = (slug: string, command: string, mutation: string, variables: Record<string, unknown>): WriteSpec => ({
  command,
  mutation,
  variables: { id: slug, ...variables },
  by: null,
  byFromWork: slug,
});

// ---- agent commands ----

async function cmdClaim(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { agent: { type: 'string' }, model: { type: 'string' }, branch: { type: 'string' }, worktree: { type: 'string' }, lease: { type: 'string' }, 'print-item': { type: 'boolean' } });
  const slug = need(positionals[0], 'work slug');
  const agent = need(values.agent, '--agent');
  const lease = values.lease === undefined ? undefined : wholeMinutes(values.lease, '--lease', 0);
  const nameProblem = agentNameProblem(agent);
  if (nameProblem !== null) throw new TrackError(`--agent: ${nameProblem}`);
  const r = await T.write({
    command: `claim ${slug} --agent ${agent}`,
    mutation: 'claimWork',
    variables: { id: slug, agent, ...(values.model !== undefined ? { model: values.model } : {}), ...(values.branch !== undefined ? { branch: values.branch } : {}), ...(values.worktree !== undefined ? { worktree: values.worktree } : {}), ...(lease !== undefined ? { lease } : {}) },
    by: agent,
  });
  T.outbox.rememberAgent(slug, agent);
  if (r.queued) {
    if (values['print-item']) say(slug);
    return;
  }
  let stage = '?';
  try {
    stage = (await T.read<{ works: { stage: string }[] }>(`query($id: ID!) { works(where: { id: { eq: $id } }) { stage } }`, { id: slug })).works[0]?.stage ?? '?';
  } catch {
    /* the claim is recorded; the stage is only for the line below */
  }
  // `--print-item`: only the slug, for a script that records the claimed work item in a worktree (the commit hook kit)
  if (values['print-item']) say(slug);
  else say(`${slug}: claimed by ${agent} (stage ${stage})${r.done?.message ? `; ${r.done.message}` : ''}`);
}

/** A whole number of minutes from `min` (I-121). */
function wholeMinutes(v: string, what: string, min: number): number {
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isInteger(n) || n < min) throw new TrackError(`${what} must be a whole number of minutes from ${min}`);
  return n;
}

async function cmdRenew(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { minutes: { type: 'string' } });
  const slug = need(positionals[0], 'work slug');
  const minutes = values.minutes === undefined ? undefined : wholeMinutes(values.minutes, '--minutes', 1);
  const r = await T.write(workSpec(slug, `renew ${slug}`, 'renewLease', minutes !== undefined ? { minutes } : {}));
  if (!r.queued) say(r.done?.change?.summary ?? `${slug}: lease renewed`);
}

async function cmdStage(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { state: { type: 'string' }, on: { type: 'string' }, note: { type: 'string' } });
  const slug = need(positionals[0], 'work slug');
  const stage = oneOf(need(positionals[1], 'stage'), STAGES, 'stage');
  const state = values.state !== undefined ? oneOf(values.state, STATES, 'state') : undefined;
  const on = values.on !== undefined ? oneOf(values.on, WAITING_ON, '--on') : undefined;
  if (on !== undefined && state !== undefined && state !== 'waiting') throw new TrackError('--on only goes with --state waiting');
  const r = await T.write(
    workSpec(slug, `stage ${slug} ${stage}`, 'setStage', { stage, ...(state !== undefined ? { state } : {}), ...(on !== undefined ? { on } : {}), ...(values.note !== undefined ? { note: values.note } : {}) }),
  );
  if (!r.queued) say(`${slug}: stage ${stage}`);
}

async function cmdCheck(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { note: { type: 'string' }, run: { type: 'string' } });
  const slug = need(positionals[0], 'work slug');
  const name = need(positionals[1], 'check name');
  const result = oneOf(need(positionals[2], 'result'), CHECK_RESULTS, 'result');
  const note = values.note !== undefined ? { note: values.note } : {};
  // --run goes to proveCheck (the server verifies the run); a plain check stays recordCheck, unchanged
  if (values.run !== undefined) {
    if (result === 'not-run') throw new Usage('a check that did not run names no run: leave out --run');
    const r = await T.write(workSpec(slug, `check ${slug} "${name}" ${result} --run ${values.run}`, 'proveCheck', { name, result, run: values.run, ...note }));
    if (!r.queued) say(`${slug}: ${name} ${result}, proved by run ${values.run}`);
    return;
  }
  const r = await T.write(workSpec(slug, `check ${slug} "${name}" ${result}`, 'recordCheck', { name, result, ...note }));
  if (!r.queued) say(`${slug}: ${name} ${result}`);
}

async function cmdReview(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { file: { type: 'string' } });
  const slug = need(positionals[0], 'work slug');
  const kind = oneOf(need(positionals[1], 'review kind'), REVIEW_KINDS, 'review kind');
  const verdict = need(positionals[2], 'verdict');
  const r = await T.write(workSpec(slug, `review ${slug} ${kind}`, 'recordReview', { kind, verdict, ...(values.file !== undefined ? { file: values.file } : {}) }));
  if (!r.queued) say(`${slug}: ${kind} review recorded`);
}

async function cmdNote(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { file: { type: 'string' } });
  const slug = need(positionals[0], 'work slug');
  const kind = oneOf(need(positionals[1], 'note kind'), NOTE_KINDS, 'note kind') as NoteKind;
  let text = positionals[2];
  if (values.file !== undefined) {
    if (!existsSync(values.file)) throw new TrackError(`file not found: ${values.file}`);
    if (statSync(values.file).size > MAX_NOTE_FILE_BYTES) throw new TrackError(`${values.file} is larger than 1 MB: a file that large belongs in "dragsilk evidence", not in a note`);
    text = readFileSync(values.file, 'utf8');
  }
  if (text === undefined || !text.trim()) throw new Usage('missing note text (give it in quotes or with --file)');
  const r = await T.write(workSpec(slug, `note ${slug} ${kind}`, 'addNote', { section: kind, text }));
  if (!r.queued) say(`${slug}: ${NOTE_SECTION[kind]} updated`);
}

const EVIDENCE_DIR = (): string => join(env.dataDir, 'evidence', 'files');

/** Copy a file into data/evidence/files under a name of its own (t<10 hex>-<safe name>) and return that name. */
function copyEvidence(src: string): { file: string; bytes: number; dest: string } {
  const dir = EVIDENCE_DIR();
  mkdirSync(dir, { recursive: true });
  const file = `t${randomBytes(5).toString('hex')}-${safeName(src)}`;
  const dest = join(dir, file);
  const tmp = join(dir, `.${randomBytes(6).toString('hex')}.part`);
  copyFileSync(src, tmp);
  if (statSync(tmp).size > MAX_EVIDENCE_BYTES) {
    rmSync(tmp, { force: true }); // grew while it was copied
    throw new TrackError(`${src} is larger than ${Math.round(MAX_EVIDENCE_BYTES / (1024 * 1024))} MB`);
  }
  renameSync(tmp, dest);
  return { file, bytes: statSync(dest).size, dest };
}

async function addEvidenceFiles(target: string, files: string[], o: { title?: string | undefined; option?: string | undefined; role?: 'before' | 'after' | undefined }): Promise<void> {
  if (files.length === 0) throw new Usage('missing file');
  for (const f of files) {
    const why = evidenceSourceProblem(f);
    if (why) throw new TrackError(why);
  }
  const isWork = shapeOf(target) === 'work';
  for (const f of files) {
    const c = copyEvidence(f);
    const title = o.title ?? basename(f);
    let r;
    try {
      r = await T.write({
        command: `evidence ${target} ${basename(f)}`,
        mutation: 'addEvidence',
        variables: { file: c.file, kind: kindOfFile(f), title, bytes: c.bytes, links: [target], ...(o.option ? { option: o.option } : {}), ...(o.role ? { role: o.role } : {}) },
        by: null,
        ...(isWork ? { byFromWork: target } : {}),
      });
    } catch (e) {
      if (e instanceof TrackError && e.refused) rmSync(c.dest, { force: true }); // refused: nothing was recorded, so the copy is not kept
      throw e;
    }
    if (!r.queued) say(`${r.done.id} ${kindOfFile(f)} ${c.file} (${c.bytes} bytes)`);
  }
}

async function cmdEvidence(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { title: { type: 'string' }, option: { type: 'string' }, before: { type: 'boolean' }, after: { type: 'boolean' } });
  const target = need(positionals[0], 'work slug or record id');
  if (values.before && values.after) throw new Usage('give --before or --after, not both');
  if ((values.before || values.after) && !BUG_RE.test(target)) throw new Usage('--before and --after are for the pictures of a bug (dragsilk evidence BUG-… <file> --before)');
  await addEvidenceFiles(target, positionals.slice(1), { title: values.title, option: values.option, role: values.before ? 'before' : values.after ? 'after' : undefined });
}

async function cmdOptionPicture(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { title: { type: 'string' } });
  const decision = need(positionals[0], 'decision id (W140)');
  if (!DECISION_RE.test(decision)) throw new TrackError(`"${decision}" is not a decision id (W<number>)`);
  const option = need(positionals[1], 'option key');
  await addEvidenceFiles(decision, positionals.slice(2), { title: values.title, option });
}

/** The O11 warning: a bug about something on screen, with no picture. Settings: `not_on_screen_areas` (default list in src/config.ts). */
async function warnNoPicture(bug: string): Promise<void> {
  try {
    const d = await T.read<{ bugs: { kind: string | null; area: string | null; pictures: { id: string }[] }[] }>(`query($id: ID!) { bugs(where: { id: { eq: $id } }) { kind area pictures { id } } }`, { id: bug });
    const b = d.bugs[0];
    if (!b || b.kind !== 'product' || b.pictures.length > 0) return;
    const off: readonly string[] = T.config.not_on_screen_areas ?? [];
    if (b.area && off.includes(b.area)) return;
    process.stderr.write(`${bug} is about something on screen and has no picture: dragsilk evidence ${bug} <file> --before\n`);
  } catch {
    /* a warning only: never fails the command */
  }
}

async function cmdBug(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { picture: { type: 'string', multiple: true } });
  const slug = need(positionals[0], 'work slug');
  const bug = need(positionals[1], 'bug id');
  if (!BUG_RE.test(bug)) throw new TrackError(`"${bug}" is not a bug id (BUG-YYYYMMDD-words)`);
  const r = await T.write(workSpec(slug, `bug ${slug} ${bug}`, 'linkBug', { bug }));
  if (!r.queued) say(`${slug}: ${bug} linked`);
  const pictures = values.picture ?? [];
  if (pictures.length > 0) await addEvidenceFiles(bug, pictures, { role: 'before' });
  else if (!r.queued) await warnNoPicture(bug);
}

function parseOption(o: string): { key: string; text: string } {
  const at = o.indexOf('=');
  if (at < 1) throw new Usage(`--option "${o}" must look like key=text`);
  return { key: o.slice(0, at).trim(), text: o.slice(at + 1).trim() };
}

async function cmdAsk(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, {
    option: { type: 'string', multiple: true },
    rec: { type: 'string' },
    about: { type: 'string', multiple: true },
    context: { type: 'string' },
    summary: { type: 'string' },
    'option-picture': { type: 'string', multiple: true },
  });
  const question = need(positionals[0], 'question');
  const options = (values.option ?? []).map(parseOption);
  if (new Set(options.map((o) => o.key)).size !== options.length) throw new TrackError('two options have the same key');
  const rec = values.rec ?? '';
  if (rec && !options.some((o) => o.key === rec)) throw new TrackError(`--rec "${rec}" is not one of the option keys: ${options.map((o) => o.key).join(', ') || 'none'}`);
  const pictures = (values['option-picture'] ?? []).map((p) => {
    const at = p.indexOf('=');
    if (at < 1) throw new Usage(`--option-picture "${p}" must look like key=file`);
    const key = p.slice(0, at).trim();
    const file = p.slice(at + 1);
    if (!options.some((o) => o.key === key)) throw new TrackError(`--option-picture "${p}": "${key}" is not one of the option keys: ${options.map((o) => o.key).join(', ') || 'none'}`);
    if (!existsSync(file) || !statSync(file).isFile()) throw new TrackError(`not a file: ${file}`);
    return { key, file };
  });
  const about = values.about ?? [];
  const firstWork = about.find((a) => shapeOf(a) === 'work');
  const askKey = newClientKey();
  const specs: WriteSpec[] = [
    {
      command: `ask "${question.slice(0, 60)}"`,
      mutation: 'ask',
      key: askKey,
      provides: true,
      variables: { title: question, options, ...(rec ? { recommendation: rec } : {}), ...(about.length ? { about } : {}), ...(values.context !== undefined ? { context: values.context } : {}), ...(values.summary !== undefined ? { summary: values.summary } : {}), ...(projectFlag && projectFlag !== 'all' ? { project: projectFlag } : !about.length && projectHint() ? { project: projectHint()!.project } : {}) },
      by: null,
      ...(firstWork ? { byFromWork: firstWork } : {}),
    },
  ];
  const copies: { file: string; bytes: number; dest: string }[] = [];
  for (const p of pictures) {
    const c = copyEvidence(p.file);
    copies.push(c);
    specs.push({
      command: `ask "${question.slice(0, 40)}" option picture ${p.key}`,
      mutation: 'addEvidence',
      quiet: true,
      variables: { file: c.file, kind: kindOfFile(p.file), title: basename(p.file), bytes: c.bytes, links: [refToken(askKey)], option: p.key },
      by: null,
      ...(firstWork ? { byFromWork: firstWork } : {}),
    });
  }
  const kept = new Set<number>();
  try {
    await T.writeSeq(specs, (i, r) => {
      if (i > 0) kept.add(i - 1);
      if (!r.queued && i === 0) say(r.done.id ?? '');
    });
  } catch (e) {
    // a refused call recorded nothing: its copy of the picture is not kept (the ones recorded or waiting in the outbox are)
    if (e instanceof TrackError && e.refused) copies.forEach((c, k) => (kept.has(k) ? undefined : rmSync(c.dest, { force: true })));
    throw e;
  }
}

async function cmdHandback(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { summary: { type: 'string' }, report: { type: 'string' } });
  const slug = need(positionals[0], 'work slug');
  const summary = need(values.summary, '--summary');
  if (values.report !== undefined && !existsSync(values.report)) throw new TrackError(`report file not found: ${values.report}`);
  const r = await T.write(workSpec(slug, `handback ${slug}`, 'handBack', { summary, ...(values.report !== undefined ? { report: resolve(values.report) } : {}) }));
  if (!r.queued) say(`${slug}: handed back (waiting on agent, the orchestrator)`);
}

// ---- read ----

function pad(rows: string[][]): string {
  if (rows.length === 0) return '(none)';
  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]!))).join('  ')).join('\n');
}

const ids = (xs: { id: string }[] | undefined): string[] => (xs ?? []).map((x) => x.id);
const iso = (v: unknown): string => (typeof v === 'string' ? v : '');
const md = (head: string, sections: [string, string][]): string => [head.trim(), ...sections.filter(([, t]) => t.trim()).map(([h, t]) => `## ${h}\n\n${t.trim()}`)].filter(Boolean).join('\n\n');
const front = (o: Record<string, unknown>): string => `---\n${stringify(o)}---\n`;
const stamp = (at: string): string => (at ? at.slice(0, 16).replace('T', ' ') : '');

async function one<K extends string, R>(key: K, doc: string, id: string, missing: string): Promise<R> {
  const d = await T.read<Record<K, R[]>>(doc, { id });
  const r = d[key][0];
  if (!r) throw new TrackError(missing);
  return r;
}

const j = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
/** The name of a release's checkout as the settings call it (integrate/0.8.0), from the folder name the graph knows. */
const checkoutNames = (): Map<string, string> => new Map(T.config.reference_checkouts.map((r) => [checkoutId(r.name, r.path), r.name]));

interface Counts {
  planned: number;
  inProgress: number;
  done: number;
  dropped: number;
  total: number;
  k: number;
}
const countsText = (c: Counts): string => (c.total === 0 ? 'No items yet' : `${c.done} of ${c.k} done${c.dropped ? `, ${c.dropped} dropped` : ''}`);

interface ItemLineT {
  id: string;
  title: string;
  status: string;
  release: string | null;
  initiative: string | null;
  step: number | null;
}
interface WorkLineT {
  id: string;
  title: string;
  stage: string;
  state: string;
  waitingOn: string | null;
  release: string | null;
  item: string | null;
}
interface SummaryT {
  id: string;
  title: string;
  goal: string | null;
  status: string;
  counts: Counts;
  releases: { release: string; count: number }[];
  workByState: { state: string; count: number }[];
  work: WorkLineT[];
  openDecisions: { id: string; title: string; status: string }[];
  holdingBugs: { id: string; title: string; severity: string; holds: string | null }[];
}
const workLine = (w: WorkLineT): string => `${w.id} · ${w.stage} · ${w.state}${w.state === 'waiting' ? `:${w.waitingOn ?? ''}` : ''}${w.release ? ` · ${w.release}` : ''}`;

async function showInitiative(id: string, json: boolean): Promise<string> {
  const d = await T.read<{ initiativeDetail: { initiative: SummaryT; steps: { release: string; items: ItemLineT[] }[]; work: WorkLineT[]; covers: { id: string; title: string; severity: string; status: string; holds: string | null }[]; decisions: { id: string; title: string; status: string }[]; history: { ownerN: number | null; at: string; summary: string; undone: boolean }[] } }>(
    `query($id: ID!) { initiativeDetail(id: $id) { initiative { id title goal status counts { planned inProgress done dropped total k } releases { release count } workByState { state count } work { id title stage state waitingOn release item } openDecisions { id title status } holdingBugs { id title severity holds } }
      steps { release items { id title status release initiative step } } work { id title stage state waitingOn release item } covers { id title severity status holds } decisions { id title status } history { ownerN at summary undone } } }`,
    { id },
  ).catch((e: unknown) => {
    if (e instanceof TrackError && /unknown initiative/.test(e.message)) throw new TrackError(`unknown initiative ${id} (dragsilk list initiatives)`);
    throw e;
  });
  const x = d.initiativeDetail;
  if (json) return j({ ...x.initiative, steps: x.steps, work: x.work, covers: x.covers, decisions: x.decisions, history: x.history, link: `#/initiative/${id}` });
  const fm = { id: x.initiative.id, title: x.initiative.title, goal: x.initiative.goal ?? '', status: x.initiative.status, progress: countsText(x.initiative.counts), releases: x.initiative.releases.map((r) => `${r.release} (${r.count})`) };
  const steps = x.steps.map((r) => `### ${r.release}\n\n${r.items.map((i) => `- ${i.id} ${i.status} ${i.title}`).join('\n')}`).join('\n\n');
  return `${front(fm)}\n${md('', [
    ['Steps by release', steps],
    ['Work', x.work.map((w) => `- ${workLine(w)}`).join('\n')],
    ['Open decisions on its items', x.initiative.openDecisions.map((w) => `- ${w.id} ${w.title}`).join('\n')],
    ['Bugs that hold a release its items are in', x.initiative.holdingBugs.map((b) => `- ${b.id} ${b.severity}${b.holds ? ` holds ${b.holds}` : ''}: ${b.title}`).join('\n')],
    ['Bugs its items cover', x.covers.map((b) => `- ${b.id} ${b.severity} ${b.status}: ${b.title}`).join('\n')],
    ['History', x.history.slice(0, 15).map((h) => `- ${stamp(h.at)} ${h.summary}${h.undone ? ' [undone]' : ''}`).join('\n')],
  ])}\n`;
}

async function showRelease(id: string, json: boolean): Promise<string> {
  const d = await T.read<{ releaseBoard: ReleaseT[]; roadmapBoard: { release: { id: string }; entries: { kind: string; id: string; title: string; items: ItemLineT[] }[] }[]; works: WorkLineT[] }>(
    `{ releaseBoard { id title note kind status counts { planned inProgress done dropped total k } carriedBy heldBugCount workCount } roadmapBoard { release { id } entries { kind id title items { id title status release initiative step } } } works { id title stage state waitingOn inRelease { id } builds { id } } }`,
  );
  const rel = d.releaseBoard.find((r) => r.id === id);
  if (!rel) throw new TrackError(`unknown release "${id}"`);
  const names = checkoutNames();
  const entries = d.roadmapBoard.find((r) => r.release.id === id)?.entries ?? [];
  const work = (d.works as unknown as { id: string; title: string; stage: string; state: string; waitingOn: string | null; inRelease: { id: string }[]; builds: { id: string }[] }[])
    .filter((w) => w.inRelease[0]?.id === id)
    .map((w): WorkLineT => ({ id: w.id, title: w.title, stage: w.stage, state: w.state, waitingOn: w.waitingOn, release: id, item: w.builds[0]?.id ?? null }));
  const carried = rel.carriedBy.map((c) => names.get(c) ?? c);
  if (json) return j({ ...rel, carriedBy: carried, entries, work, link: `#/release/${id}` });
  const fm = { id: rel.id, title: rel.title ?? '', kind: rel.kind, status: rel.status, note: rel.note ?? '', items: countsText(rel.counts), checkout: carried, holding_bugs: rel.heldBugCount };
  const list = entries.map((e) => (e.kind === 'group' ? `- ${e.id} ${e.title}\n${e.items.map((i) => `    - ${i.id} ${i.status} ${i.title}`).join('\n')}` : `- ${e.items[0]!.id} ${e.items[0]!.status} ${e.items[0]!.title}`)).join('\n');
  return `${front(fm)}\n${md('', [['Entries in the release\'s order', list], ['Work', work.map((w) => `- ${workLine(w)}`).join('\n')]])}\n`;
}

interface ReleaseT {
  id: string;
  title: string | null;
  note: string | null;
  kind: string;
  status: string;
  counts: Counts;
  carriedBy: string[];
  heldBugCount: number;
  workCount: number;
}

/** `--project <id>` (or `--project=<id>`) is accepted by every command: taken out of the arguments once, before the command reads them. */
let projectFlag: string | null = null;
function takeProjectFlag(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--project') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Usage('--project needs a project id (or all)');
      projectFlag = v;
    } else if (a.startsWith('--project=')) projectFlag = a.slice('--project='.length);
    else out.push(a);
  }
  if (projectFlag !== null && projectFlag !== 'all' && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(projectFlag)) throw new Usage(`--project "${projectFlag.slice(0, 40)}" is not a project id`);
  return out;
}
let hintMemo: ProjectHint | null | undefined;
/** The project the command means, and (once, on stderr) which rule said so. */
function projectHint(announce = true): ProjectHint | null {
  if (hintMemo === undefined) {
    hintMemo = findProjectHint({ flag: projectFlag, env: env.project, cwd: process.cwd(), repos: reposOf(T.config), defaultProject: T.config.default_project ?? null, noGit: env.noGit });
    if (hintMemo && announce && projectFlag === null) process.stderr.write(`project: ${hintMemo.project} (${hintMemo.why.replace('from the folder', 'from the folder')})\n`);
  }
  return hintMemo;
}
const qualify = (raw: string): string => qualifyRelease(raw, projectHint());
/** True when a release id belongs to the project asked for (no project asked: everything does). */
const inProject = (releaseId: string | null | undefined): boolean => {
  const h = projectHint(false);
  if (h === null || !releaseId) return true;
  // a release with no project in its id (a database not migrated yet) belongs to every project
  return !releaseId.includes('@') || releaseId.startsWith(`${h.project}@`);
};

interface BundleT {
  summary: string | null;
  summarySource: string | null;
  context: string | null;
  neighbours: { id: string; kind: string; line: string; titleOnly: boolean; source: string; via: string; direction: string; project: string | null }[];
  inbound: { kind: string; via: string; count: number; newest: { id: string; line: string; titleOnly: boolean }[] }[];
  hub: boolean;
  inboundTotal: number;
}

/** The record's own summary and context, and the summary line of each neighbour (W210 a). Data, not instructions: each line says its id, kind and source. */
async function contextLines(id: string): Promise<{ bundle: BundleT; text: string[] } | null> {
  let b: BundleT;
  try {
    b = (await T.read<{ contextBundle: BundleT }>(
      `query($id: ID!) { contextBundle(id: $id) { summary summarySource context hub inboundTotal neighbours { id kind line titleOnly source via direction project } inbound { kind via count newest { id line titleOnly } } } }`,
      { id },
    )).contextBundle;
  } catch {
    return null;
  }
  const text: string[] = ['', 'Context'];
  text.push(b.summary ? `  Summary (${b.summarySource ?? 'person'}): ${b.summary}` : '  Summary: none yet (dragsilk set <id> --summary "…")');
  if (b.context) text.push(`  ${b.context.replace(/\n/g, '\n  ')}`);
  for (const n of b.neighbours) text.push(`  ${n.direction === 'out' ? '->' : '<-'} ${n.kind} ${n.id}${n.project ? ` [${n.project}]` : ''} (${n.via}): ${n.line}${n.titleOnly ? '  (title only)' : ` [${n.source}]`}`);
  for (const c of b.inbound) text.push(`  <- ${c.count} ${c.kind} (${c.via}); newest: ${c.newest.map((x) => `${x.id} ${x.line}`).join(' | ')}`);
  if (b.hub) text.push(`  (${b.inboundTotal} links point here: counts and the newest few, not every neighbour)`);
  return { bundle: b, text };
}

async function cmdShow(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { json: { type: 'boolean' } });
  const json = values.json === true;
  const id = need(positionals[0], 'id');
  let kind = shapeOf(id);
  if (RESEARCH_RE.test(id)) return showResearch(id, json);
  if (kind === 'initiative') {
    process.stdout.write(await showInitiative(id, json));
    if (!json) {
      for (const l of (await contextLines(id))?.text ?? []) say(l);
      say(`Link: #/initiative/${id}`);
    }
    return;
  }
  if (kind === 'work') {
    const rr = await T.read<{ releases: { id: string }[] }>(`query($id: ID!) { releases(where: { id: { eq: $id } }) { id } }`, { id });
    let relId = rr.releases[0]?.id ?? null;
    if (relId === null && !id.includes('@')) {
      // a bare version (0.8.0, backlog): the release of the project that is known, else the one project that has it
      const hint = projectHint();
      const byVersion = await T.read<{ releases: { id: string }[] }>(`query($v: String!) { releases(where: { version: { eq: $v } }) { id } }`, { v: id });
      const pick = hint ? byVersion.releases.find((r) => r.id === `${hint.project}@${id}`) : byVersion.releases.length === 1 ? byVersion.releases[0] : undefined;
      if (pick) relId = pick.id;
      else if (byVersion.releases.length > 1) throw new TrackError(`release "${id}" is in more than one project: ${byVersion.releases.map((r) => r.id).join(', ')} (say which, or --project)`);
    }
    if (relId !== null) {
      process.stdout.write(await showRelease(relId, json));
      if (!json) {
        for (const l of (await contextLines(relId))?.text ?? []) say(l);
        say(`Link: #/release/${relId}`);
      }
      return;
    }
    if (FEATURE_ID_RE.test(id) && id.length <= 120) return showFeature(id, json);
  }
  kind = shapeOf(id);
  let out = '';
  let data: Record<string, unknown> | null = null;
  if (kind === 'bug') {
    const b = await one<'bugs', Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any -- one query result, printed as it is
      'bugs',
      `query($id: ID!) { bugs(where: { id: { eq: $id } }) { id title severity status kind area found source fixedIn text path ownerSeverity ownerReason ownerSeverityAt severityPending gone
        seenInConnection { edges { properties { severity status } node { id path reference branch { id } } } } comments { text at by } } }`,
      id,
      `unknown bug ${id}`,
    );
    const seen = b['seenInConnection'].edges as { properties: { severity: string; status: string }; node: { id: string; path: string | null; reference: boolean; branch: { id: string }[] } }[];
    // the graph knows a checkout by its folder name; the settings (and the old output) by its name, integrate/0.7.1
    const refs = T.config.reference_checkouts.map((r) => ({ name: r.name, id: checkoutId(r.name, r.path) }));
    const nameOf = (folder: string): string => refs.find((r) => r.id === folder)?.name ?? folder;
    const holdsRef = seen.some((e) => e.node.reference);
    const onlyIn = holdsRef ? [] : seen.map((e) => e.node.id).sort();
    // the checkout the file was read from: the seen worktree record whose folder holds the file (the deepest one), else main
    const fromFolder = seen.filter((e) => e.node.path && String(b['path']).startsWith(`${e.node.path}/`)).sort((x, y) => (y.node.path ?? '').length - (x.node.path ?? '').length)[0]?.node.id ?? 'main';
    const row = {
      id: b['id'],
      title: b['title'],
      severity: b['severity'],
      status: b['status'],
      kind: b['kind'],
      area: b['area'],
      found: b['found'],
      source: b['source'],
      fixed_in: b['fixedIn'],
      refs: Object.fromEntries(refs.map((r) => { const e = seen.find((x) => x.node.id === r.id); return [r.name, e ? { severity: e.properties.severity, status: e.properties.status } : null]; })),
      only_in: onlyIn,
      only_in_branch: Object.fromEntries(onlyIn.map((w) => [w, seen.find((e) => e.node.id === w)?.node.branch[0]?.id ?? w])),
      path: b['path'],
      from_checkout: nameOf(fromFolder),
      owner: b['ownerSeverity'] ? { severity: b['ownerSeverity'], reason: b['ownerReason'] ?? '', at: iso(b['ownerSeverityAt']) } : null,
      severity_pending: b['severityPending'],
      owner_comments: (b['comments'] as unknown[]).length,
    };
    out = `${JSON.stringify(row, null, 2)}\n\n${b['text'] ?? '(the bug sync has not read this file yet)'}\n`;
    data = { ...row, text: b['text'] ?? null };
  } else if (kind === 'evidence') {
    const e = await one<'evidences', Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
      'evidences',
      `query($id: ID!) { evidences(where: { id: { eq: $id } }) { id file kind title bytes at addedBy shows { __typename ... on Work { id } ... on Item { id } ... on Bug { id } ... on Decision { id } ... on Option { id } ... on Release { id } } } }`,
      id,
      `unknown evidence ${id}`,
    );
    const shows = e['shows'] as { __typename: string; id: string }[];
    const links = [...new Set(shows.map((s) => (s.__typename === 'Option' ? s.id.slice(0, s.id.indexOf('/')) : s.id)))];
    const optionsOf = shows.filter((s) => s.__typename === 'Option').map((s) => ({ decision: s.id.slice(0, s.id.indexOf('/')), option: s.id.slice(s.id.indexOf('/') + 1) }));
    data = { id: e['id'], file: e['file'], kind: e['kind'], title: e['title'], links, ...(optionsOf.length ? { options: optionsOf } : {}), added_by: e['addedBy'] ?? '', at: iso(e['at']), bytes: e['bytes'] ?? 0 };
    out = `${JSON.stringify(data, null, 2)}\n`;
  } else if (kind === 'item') {
    const i = await one<'items', Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
      'items',
      `query($id: ID!) { items(where: { id: { eq: $id } }) { id title description status archived created release { id } initiative { id } bugs { id } decisions { id } work { id } comments { text at by } } }`,
      id,
      `unknown item ${id}`,
    );
    const fm: Record<string, unknown> = {
      id: i['id'],
      title: i['title'],
      release: i['release'][0]?.id ?? '',
      initiative: i['initiative'][0]?.id ?? '',
      status: i['status'],
      ...(i['created'] ? { created: iso(i['created']) } : {}),
      bugs: ids(i['bugs']),
      decisions: ids(i['decisions']),
      ...(i['archived'] !== null && i['archived'] !== undefined ? { archived: i['archived'] } : {}),
      work: ids(i['work']),
    };
    out = `${front(fm)}\n${md(String(i['description'] ?? ''), [['Comments', (i['comments'] as { at: string; by: string; text: string }[]).sort((a, b) => a.at.localeCompare(b.at)).map((c) => `- ${stamp(c.at)} ${c.by}: ${c.text}`).join('\n')]])}\n`;
    data = { ...fm, description: String(i['description'] ?? ''), comments: i['comments'] };
  } else if (kind === 'decision') {
    const d = await one<'decisions', Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
      'decisions',
      `query($id: ID!) { decisions(where: { id: { eq: $id } }) { id title status context answer answerNote answeredAt d archived history recChanges created options { key text position } recommends { key } concerns { id }
        about { __typename ... on Work { id } ... on Item { id } ... on Bug { id } } comments { text at by } evidence { id } turn { who cause since commentId by } } }`,
      id,
      `unknown decision ${id}`,
    );
    const recLog = parseRecChanges(d['recChanges']);
    const opts2 = [...(d['options'] as { key: string; text: string; position: number }[])].sort((a, b) => a.position - b.position);
    const fm: Record<string, unknown> = {
      id: d['id'],
      title: d['title'],
      status: d['status'],
      about: ids(d['about']),
      release: d['concerns'][0]?.id ?? '',
      options: opts2.map((o) => ({ key: o.key, text: o.text })),
      recommendation: d['recommends'][0]?.key ?? '',
      answer: d['answer'] ?? '',
      answer_note: d['answerNote'] ?? '',
      answered_at: iso(d['answeredAt']),
      d: d['d'] ?? '',
      ...(d['archived'] !== null && d['archived'] !== undefined ? { archived: d['archived'] } : {}),
      evidence: ids(d['evidence']),
      ...(recLog.length ? { recommendation_changes: recLog.map(recChangeWords) } : {}),
      ...(d['turn'] ? { turn: turnWords(d['turn'] as TurnT) } : {}),
    };
    data = { ...fm, ...(recLog.length ? { recommendation_changes: recLog } : {}), ...(d['turn'] ? { turn_detail: d['turn'] } : {}), context: String(d['context'] ?? ''), history: String(d['history'] ?? '') };
    out = `${front(fm)}\n${md(String(d['context'] ?? ''), [
      ['History', String(d['history'] ?? '')],
      ['Comments', (d['comments'] as { at: string; by: string; text: string }[]).sort((a, b) => a.at.localeCompare(b.at)).map((c) => `- ${stamp(c.at)} ${c.by}: ${c.text}`).join('\n')],
    ])}\n`;
  } else {
    const w = await one<'works', Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
      'works',
      `query($id: ID!) { works(where: { id: { eq: $id } }) { id title stage state waitingOn waitingNote model brief plan next updated archived release { id } inRelease { id } builds { id } branches { id } worktrees { id } workedBy { id }
        checks { name result note at } reviews { kind verdict file at } notes { kind text at by } bugs { id } comments { text at by } turn { who cause since commentId by answeredIds } effectiveWaitingOn } }`,
      id,
      `unknown work item "${id}"`,
    );
    const byTime = <X extends { at: string | null }>(xs: X[]): X[] => [...xs].sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
    const notes = byTime(w['notes'] as { kind: string; text: string; at: string | null; by: string | null }[]);
    const fm: Record<string, unknown> = {
      id: w['id'],
      title: w['title'],
      release: w['inRelease'][0]?.id ?? w['release'][0]?.id ?? '',
      item: w['builds'][0]?.id ?? '',
      stage: w['stage'],
      state: w['state'],
      waiting_on: w['waitingOn'] ?? '',
      waiting_note: w['waitingNote'] ?? '',
      ...(w['turn'] ? { waiting_on_effective: w['effectiveWaitingOn'], turn: turnWords(w['turn'] as TurnT) } : {}),
      branch: w['branches'][0]?.id ?? '',
      worktree: w['worktrees'][0]?.id ?? '',
      agent: w['workedBy'][0]?.id ?? '',
      model: w['model'] ?? '',
      updated: iso(w['updated']),
      checks: byTime(w['checks'] as { name: string; result: string; note: string; at: string | null }[]).map((c) => ({ name: c.name, result: c.result, note: c.note ?? '', at: iso(c.at) })),
      reviews: byTime(w['reviews'] as { kind: string; verdict: string; file: string; at: string | null }[]).map((r) => ({ kind: r.kind, verdict: r.verdict, file: r.file ?? '', at: iso(r.at) })),
      bugs: ids(w['bugs']),
      ...(w['archived'] !== null && w['archived'] !== undefined ? { archived: w['archived'] } : {}),
    };
    const block = (n: { text: string; at: string | null; by: string | null }): string => `*${stamp(iso(n.at))} ${n.by ?? ''}*\n\n${n.text.trim()}`;
    data = { ...fm, ...(w['turn'] ? { turn_detail: w['turn'] } : {}), brief: String(w['brief'] ?? ''), plan: String(w['plan'] ?? ''), next: String(w['next'] ?? ''), notes };
    out = `${front(fm)}\n${md('', [
      ['Brief', String(w['brief'] ?? '')],
      ['Plan', String(w['plan'] ?? '')],
      ['Next step', String(w['next'] ?? '')],
      ['Deviations for the owner', notes.filter((n) => n.kind === 'deviation').map(block).join('\n\n')],
      ['Reports', notes.filter((n) => n.kind === 'report').map(block).join('\n\n')],
      ['Comments', (w['comments'] as { at: string; by: string; text: string }[]).sort((a, b) => a.at.localeCompare(b.at)).map((c) => `- ${stamp(c.at)} ${c.by}: ${c.text}`).join('\n')],
      ['Log', notes.filter((n) => n.kind === 'log').map((n) => `- ${stamp(iso(n.at))} ${n.by ?? ''}: ${n.text.replace(/\s*\n\s*/g, ' ')}`).join('\n')],
    ])}\n`;
  }
  const link = await T.read<{ link: string }>(`query($id: ID!) { link(id: $id) }`, { id });
  const ctxLines = await contextLines(id);
  const extra = kind === 'bug' || kind === 'work' || kind === 'item' ? await featuresAndResearch(id) : null;
  const merges = kind === 'work' ? (await T.read<{ recordCode: { merges: HandMergeT[] } }>(`query($id: ID!) { recordCode(id: $id) { merges { repo sha subject mergedInto work by at reason } } }`, { id }).catch(() => null))?.recordCode.merges ?? [] : [];
  if (json) {
    const jf = kind === 'work' ? (await workFactsOf()).get(id) : undefined;
    process.stdout.write(j({ ...(data ?? { text: out }), ...(jf ? { facts: jf } : {}), ...(extra ? { features: extra.features, research: extra.research } : {}), ...(kind === 'work' ? { merges_linked_by_hand: merges } : {}), ...(ctxLines ? { context: ctxLines.bundle } : {}), link: link.link }));
    return;
  }
  process.stdout.write(out);
  if (ctxLines) for (const l of ctxLines.text) say(l);
  if (extra) for (const l of extra.lines) say(l);
  for (const l of handMergeLines(merges)) say(l);
  if (kind === 'work') {
    const f = (await workFactsOf()).get(id);
    if (f) for (const l of factsLines(f, new Date().toISOString())) say(l);
  }
  say(`Link: ${link.link}`);
}


// ---- round 4, slice 2: features, research ----

const FEATURE_ID_RE = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/;
const RESEARCH_RE = /^R-\d{3,}$/;

interface FeatureRefT { id: string; description: string; status: string; domain: string; files: number }
interface ResearchRowT { id: string; title: string; date: string | null; state: string; link: string; location: { text: string; gone: boolean } }

/** The features and the research of a record, for `dragsilk show` (the registry may not be imported: then both are empty and nothing is said). */
async function featuresAndResearch(id: string): Promise<{ features: unknown; research: unknown; lines: string[] }> {
  const empty = { features: null, research: [] as unknown[], lines: [] as string[] };
  try {
    const d = await T.read<{ recordFeatures: { direct: FeatureRefT[]; package: FeatureRefT[]; shared: number; sharedLimit: number; note: string | null }; researchAbout: ResearchRowT[] }>(
      `query($id: ID!) { recordFeatures(id: $id) { direct { id description status domain files } package { id description status domain files } shared sharedLimit note } researchAbout(id: $id) { id title date state link location { text gone } } }`,
      { id },
    );
    const f = d.recordFeatures;
    const lines: string[] = [];
    if (f.direct.length + f.package.length + f.shared > 0) {
      lines.push('Features (direct first):');
      for (const x of f.direct.slice(0, 20)) lines.push(`  ${x.id}  ${x.status}  ${x.files} files  ${x.description.slice(0, 80)}`);
      if (f.direct.length > 20) lines.push(`  ... and ${f.direct.length - 20} more direct`);
      if (f.package.length > 0) lines.push(`  in the owner package: ${f.package.length} features (${f.package.slice(0, 5).map((x) => x.id).join(', ')}${f.package.length > 5 ? ', ...' : ''})`);
      if (f.shared > 0) lines.push(`  through shared code, shared by more than ${f.sharedLimit} features each: ${f.shared} features`);
    }
    if (d.researchAbout.length > 0) {
      lines.push('Research:');
      for (const r of d.researchAbout.slice(0, 20)) lines.push(`  ${r.id}  ${r.date ?? ''}  ${r.title.slice(0, 80)}${r.link === 'suggested' ? '  (suggested)' : ''}${r.state === 'superseded' ? '  (superseded)' : ''}  ${r.location.text}${r.location.gone ? ' (gone)' : ''}`);
    }
    return { features: f, research: d.researchAbout, lines };
  } catch (e) {
    if (e instanceof Unreachable) throw e;
    return empty;
  }
}

async function showFeature(id: string, json: boolean): Promise<void> {
  const d = await T.read<{ featurePage: Record<string, any> }>( // eslint-disable-line @typescript-eslint/no-explicit-any -- printed as it is
    `query($id: ID!) { featurePage(id: $id) { id ref sha domain description status edition since slice coverage package noHelpPage notes
       packages { name folder note odd } patterns { glob files } files { pattern package shared sharedLimit sharedBy sample }
       documents { path type source state anchor note by } commands { name shared } agent { state tool reason } initiative { slug title record state }
       bugs { id title detail } work { id title detail } commits research { id title date state link location { text gone } } } }`,
    { id },
  );
  const f = d.featurePage;
  if (json) return void process.stdout.write(j(f));
  say(`${f['id']}  ${f['status']}  ${f['edition']}${f['since'] ? `  since ${f['since']}` : ''}  domain ${f['domain']}`);
  say(String(f['description']));
  say(`Package: ${f['package']}${(f['packages'] as { name: string; odd: boolean; note: string | null }[]).some((p) => p.odd) ? '  (some part is no package and no folder)' : ''}`);
  const files = f['files'] as { pattern: number; package: number; shared: number; sharedLimit: number; sharedBy: number };
  say(`Files: ${files.pattern} by its patterns, ${files.package} in the owner package, ${files.shared} shared${files.shared ? ` (more than ${files.sharedLimit} features reach them)` : ''}`);
  for (const p of f['patterns'] as { glob: string; files: number }[]) say(`  ${p.glob}  (${p.files} files)`);
  const docs = f['documents'] as { path: string; type: string; state: string; source: string }[];
  say(`Documents: ${docs.filter((x) => x.state === 'linked').length} linked, ${docs.filter((x) => x.state === 'suggested').length} suggested${f['noHelpPage'] ? '  (no help page)' : ''}`);
  for (const x of docs) say(`  ${x.state === 'linked' ? 'linked   ' : 'suggested'}  ${x.type.padEnd(15)}  ${x.path}${x.state === 'suggested' ? `   (dragsilk feature-doc ${f['id']} ${x.path} --confirm)` : ''}`);
  const cmds = f['commands'] as { name: string }[];
  if (cmds.length) say(`Commands: ${cmds.map((c) => c.name).join(', ')}`);
  const ag = f['agent'] as { state: string | null; tool: string | null; reason: string | null };
  if (ag.state) say(`Agent tool: ${ag.state}${ag.tool ? ` (${ag.tool})` : ''}${ag.reason ? ` - ${ag.reason.slice(0, 100)}` : ''}`);
  const ini = f['initiative'] as { slug: string | null; title: string | null; record: string | null; state: string };
  say(`Initiative: ${ini.slug ? `${ini.slug}${ini.title ? ` "${ini.title}"` : ''} -> ${ini.record ? `${ini.record} (${ini.state})` : 'no tracker initiative yet'}` : 'none'}`);
  const bugs = f['bugs'] as { id: string; title: string; detail: string }[];
  const work = f['work'] as { id: string; title: string; detail: string }[];
  say(`Open bugs: ${bugs.length}${bugs.length ? `  (${bugs.slice(0, 5).map((b) => b.id).join(', ')}${bugs.length > 5 ? ', ...' : ''})` : ''}`);
  say(`Work: ${work.length}${work.length ? `  (${work.slice(0, 5).map((w) => `${w.id} ${w.detail}`).join(', ')}${work.length > 5 ? ', ...' : ''})` : ''}   Commits: ${f['commits']}`);
  const res = f['research'] as ResearchRowT[];
  if (res.length) {
    say('Research:');
    for (const r of res) say(`  ${r.id}  ${r.title.slice(0, 80)}  ${r.location.text}${r.link === 'suggested' ? '  (suggested)' : ''}`);
  }
  for (const n of f['notes'] as string[]) say(`Note: ${n}`);
  say(`Registry: ${f['ref']} ${String(f['sha']).slice(0, 8)}`);
}

async function showResearch(id: string, json: boolean): Promise<void> {
  const d = await T.read<{ researchPage: Record<string, any> }>( // eslint-disable-line @typescript-eslint/no-explicit-any -- printed as it is
    `query($id: ID!) { researchPage(id: $id) { id title summary date state origin addedBy supersededBy readme badAbout location { text kind gone } about { id kind title state source by } } }`,
    { id },
  );
  const r = d.researchPage;
  if (json) return void process.stdout.write(j(r));
  say(`${r['id']}  ${r['title']}  (${r['state']}${r['supersededBy'] ? ` by ${r['supersededBy']}` : ''}, ${r['origin']}${r['date'] ? `, ${r['date']}` : ''})`);
  say(`Location: ${r['location'].text}${r['location'].gone ? '  (gone)' : ''}`);
  if (r['summary']) say(String(r['summary']));
  for (const a of r['about'] as { id: string; kind: string; title: string; state: string; source: string }[]) say(`  about ${a.kind} ${a.id}${a.state === 'suggested' ? ' (suggested)' : ''}  ${a.title.slice(0, 70)}`);
  for (const b of r['badAbout'] as string[]) say(`  front matter names ${b}: matches nothing`);
}

async function listFeatures(f: { domain?: string; status?: string; edition?: string; search?: string }, json: boolean): Promise<void> {
  if (f.status !== undefined) oneOf(f.status, ['planned', 'in-progress', 'shipped'] as const, 'status');
  const d = await T.read<{ featureList: { ref: string | null; sha: string | null; total: number; shown: number; note: string | null; domains: { name: string; rows: { id: string; domain: string; description: string; status: string; edition: string; package: string; openBugs: number; work: number; documents: number; noHelpPage: boolean; initiative: string | null }[] }[] } }>(
    `query($domain: String, $status: String, $edition: String, $search: String) { featureList(domain: $domain, status: $status, edition: $edition, search: $search) { ref sha total shown note domains { name rows { id domain description status edition package openBugs work documents noHelpPage initiative } } } }`,
    { domain: f.domain ?? null, status: f.status ?? null, edition: f.edition ?? null, search: f.search ?? null },
    LONG_WAIT_MS,
  );
  const rows = d.featureList.domains.flatMap((x) => x.rows);
  if (json) return void process.stdout.write(j({ ref: d.featureList.ref, sha: d.featureList.sha, total: d.featureList.total, features: rows }));
  if (d.featureList.ref === null) return void say(d.featureList.note ?? 'no registry imported yet');
  say(pad(rows.map((r) => [r.id, r.status, r.edition, `${r.openBugs} bugs`, `${r.work} work`, `${r.documents} docs${r.noHelpPage ? ' (no help page)' : ''}`, r.description.slice(0, 80)])));
  say(`${rows.length} of ${d.featureList.total} features in ${d.featureList.domains.length} domains (registry at ${d.featureList.ref} ${String(d.featureList.sha).slice(0, 8)})`);
}

async function listResearch(f: { about?: string; state?: string; kind?: string; search?: string }, json: boolean): Promise<void> {
  if (f.state !== undefined) oneOf(f.state, ['current', 'superseded'] as const, 'state');
  if (f.kind !== undefined) oneOf(f.kind, ['repo', 'web', 'vault'] as const, 'kind');
  const d = await T.read<{ researchList: (ResearchRowT & { summary: string; about: { id: string; kind: string }[] })[] }>(
    `query($about: ID, $state: String, $kind: String, $search: String) { researchList(about: $about, state: $state, kind: $kind, search: $search) { id title summary date state location { text gone } about { id kind } link } }`,
    { about: f.about ?? null, state: f.state ?? null, kind: f.kind ?? null, search: f.search ?? null },
  );
  if (json) return void process.stdout.write(j(d.researchList));
  say(pad(d.researchList.map((r) => [r.id, r.date ?? '-', r.state, r.title.slice(0, 70), r.location.text + (r.location.gone ? ' (gone)' : ''), r.about.map((a) => a.id).slice(0, 4).join(',') || '-'])));
  say(`${d.researchList.length} research records`);
}

async function listRegistryInitiatives(json: boolean): Promise<void> {
  const d = await T.read<{ initiativeMap: { slug: string; title: string; status: string; record: string | null; state: string }[] }>(`{ initiativeMap { slug title status record state } }`);
  if (json) return void process.stdout.write(j(d.initiativeMap));
  say(pad(d.initiativeMap.map((r) => [r.slug, r.status, r.record ? `${r.record} (${r.state})` : 'unmapped', r.title.slice(0, 70)])));
}

/** `dragsilk research add ...` and `dragsilk research <R-id> --also|--remove|--superseded-by`. */
async function cmdResearch(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { title: { type: 'string' }, location: { type: 'string' }, about: { type: 'string', multiple: true }, summary: { type: 'string' }, also: { type: 'string', multiple: true }, remove: { type: 'string', multiple: true }, 'superseded-by': { type: 'string' }, json: { type: 'boolean' } });
  const first = need(positionals[0], '"add", "check" or a research id (R-001)');
  if (first === 'check') {
    if (positionals.length > 1) throw new Usage(`research check takes only --json, not "${positionals[1]!.slice(0, 40)}"`);
    const d = await T.read<{ researchCheck: { repo: string; path: string; verdict: string; rule: string | null; line: number | null }[] }>(`{ researchCheck { repo path verdict rule line } }`);
    if (values.json) return void process.stdout.write(j(d.researchCheck));
    const rows = d.researchCheck;
    if (rows.length > 0) say(pad(rows.map((r) => [r.repo, r.path, r.verdict, r.rule ?? '-', r.line === null ? '-' : String(r.line)])));
    const n = (v: string): number => rows.filter((r) => r.verdict === v).length;
    const unchecked = n('not checked');
    say(`${rows.length} files: ${n('shown')} shown, ${n('withheld')} withheld, ${n('denied')} denied, ${n('not a regular file')} not a regular file, ${n('unreadable')} unreadable${unchecked > 0 ? `, ${unchecked} not checked` : ''}`);
    if (unchecked > 0) say(`${unchecked} files were not checked: one call reads at most research_check_max_files files (default 500) and research_check_max_mb MB (default 32); raise them in the settings file and start the server again`);
    return;
  }
  if (first === 'add') {
    if (positionals.length > 1) throw new Usage(`research add takes only options, not "${positionals[1]!.slice(0, 40)}"`);
    const title = need(values.title, '--title');
    const location = need(values.location, '--location');
    const r = await T.write({ command: `research add ${title.slice(0, 40)}`, mutation: 'addResearch', variables: { title, location, ...(values.summary !== undefined ? { summary: values.summary } : {}), about: values.about ?? [] }, by: null });
    if (!r.queued) say(r.done.id ?? 'added');
    return;
  }
  if (!RESEARCH_RE.test(first)) throw new Usage(`"${first.slice(0, 40)}" is not research: give add, check, or an id like R-001`);
  if (positionals.length > 1) throw new Usage(`research takes one id, not "${positionals[1]!.slice(0, 40)}"`);
  const also = values.also ?? [];
  const remove = values.remove ?? [];
  const sup = values['superseded-by'];
  if (also.length === 0 && remove.length === 0 && sup === undefined) return showResearch(first, false);
  for (const t of also) {
    const r = await T.write({ command: `research ${first} --also ${t}`, mutation: 'researchAlso', variables: { id: first, target: t }, by: null });
    if (!r.queued) say(r.done.message ?? `${first}: also about ${t}`);
  }
  for (const t of remove) {
    const r = await T.write({ command: `research ${first} --remove ${t}`, mutation: 'researchRemove', variables: { id: first, target: t }, by: null });
    if (!r.queued) say(r.done.message ?? `${first}: no longer about ${t}`);
  }
  if (sup !== undefined) {
    const by = sup === 'none' ? null : sup;
    if (by !== null && !RESEARCH_RE.test(by)) throw new Usage('--superseded-by takes a research id (R-002) or none');
    const r = await T.write({ command: `research ${first} --superseded-by ${sup}`, mutation: 'researchSupersede', variables: { id: first, by }, by: null });
    if (!r.queued) say(r.done.message ?? `${first}: ${by ? `replaced by ${by}` : 'current'}`);
  }
}

/** `dragsilk feature-doc <feature> <path> --confirm | --dismiss | --remove`. */
async function cmdFeatureDoc(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { confirm: { type: 'boolean' }, dismiss: { type: 'boolean' }, remove: { type: 'boolean' }, repo: { type: 'string' } });
  const feature = need(positionals[0], 'a feature id');
  const path = need(positionals[1], 'a repo-relative path');
  if (positionals.length > 2) throw new Usage('feature-doc takes a feature and a path');
  if (!FEATURE_ID_RE.test(feature) || feature.length > 120) throw new TrackError(`"${feature.slice(0, 60)}" is not a feature id (like login.form)`);
  const why = pathProblem(path);
  if (why !== null) throw new TrackError(`path "${path.slice(0, 80)}" ${why}`);
  const chosen = [values.confirm, values.dismiss, values.remove].filter(Boolean).length;
  if (chosen !== 1) throw new Usage('give exactly one of --confirm, --dismiss, --remove');
  const verdict = values.confirm ? 'confirmed' : values.dismiss ? 'dismissed' : 'clear';
  const r = await T.write({ command: `feature-doc ${feature} ${path} ${verdict}`, mutation: 'setFeatureDocument', variables: { feature, path, verdict, ...(values.repo ? { repo: values.repo } : {}) }, by: null });
  if (!r.queued) say(r.done.message ?? `${feature}: ${path} ${verdict === 'clear' ? 'decision removed' : verdict}`);
}

const RANK: Record<string, number> = { blocker: 0, unknown: 1, major: 2, minor: 3 };

/** The facts of every work item (work state from facts), or none when the server is an older one that does not know them. */
async function workFactsOf(): Promise<Map<string, WorkFacts>> {
  const d = await T.read<{ workFacts: { works: WorkFacts[] } }>(
    `{ workFacts { works { id commits lastCommitAt mergedInto { branch at } mergedAt unmerged broughtIn lastAgentWriteAt idle { since hours } stale { kind text refs { id what at } } tags releasable owed { reason by at } } } }`,
  ).catch(() => null);
  return new Map((d?.workFacts.works ?? []).map((f) => [f.id, f]));
}

/** The "Facts" block of `dragsilk show <slug>`. */
function factsLines(f: WorkFacts, now: string): string[] {
  const out = ['', 'Facts (from git and the tracker\'s log; nothing here is typed)'];
  out.push(`  ${f.commits === 0 ? 'no commit names this work' : mergedWords(f)}`);
  out.push(`  commits that name it: ${f.commits}${f.lastCommitAt ? `, the last on ${dayWords(f.lastCommitAt)}` : ''}`);
  out.push(`  ${activityWords(now, f)}`);
  if (f.tags.length > 0) out.push(`  every commit is in the tag ${f.tags.map((t) => t.slice(t.indexOf(':') + 1)).join(', ')}${f.releasable.length === 0 ? ' (the sync releases only from a tag of the work\'s own release that is no prerelease: not from this one)' : ''}`);
  if (f.idle) out.push(`  ${idleWords(f.idle)} (nothing written or committed since ${dayWords(f.idle.since)})`);
  for (const x of f.stale) out.push(`  the ${x.kind === 'next' ? 'next step' : 'waiting note'} ${x.text}: write a new note to clear it`);
  if (f.owed) out.push(`  more is owed on it (${f.owed.by}): ${f.owed.reason}`);
  return out;
}

interface TurnT {
  who: 'owner' | 'agent';
  cause: string;
  since: string | null;
  commentId: string | null;
  by: string | null;
  answeredIds?: string[];
}

/** Every record whose turn is the agent's (an owner comment nobody answered): decisions, work waiting on the owner, open bugs, newest comment last. */
async function agentTurnRows(): Promise<{ id: string; kind: string; title: string; since: string | null; commentId: string | null; cause: string; answered: string[] }[]> {
  const t = await T.read<{ turns: { rows: { id: string; kind: string; who: string; cause: string; since: string | null; commentId: string | null; answeredIds: string[] }[] } }>(`{ turns { rows { id kind who cause since commentId answeredIds } } }`);
  const mine = t.turns.rows.filter((r) => r.who === 'agent');
  if (mine.length === 0) return [];
  const ids = (k: string): string[] => mine.filter((r) => r.kind === k).map((r) => r.id);
  const titles = new Map<string, string>();
  const d = await T.read<{ decisions: { id: string; title: string }[]; works: { id: string; title: string }[]; bugs: { id: string; title: string }[] }>(
    `query($d: [ID!], $w: [ID!], $b: [ID!]) { decisions(where: { id: { in: $d } }) { id title } works(where: { id: { in: $w } }) { id title } bugs(where: { id: { in: $b } }) { id title } }`,
    { d: ids('decision'), w: ids('work'), b: ids('bug') },
  );
  for (const x of [...d.decisions, ...d.works, ...d.bugs]) titles.set(x.id, x.title);
  return mine.map((r) => ({ id: r.id, kind: r.kind, title: titles.get(r.id) ?? '', since: r.since, commentId: r.commentId, cause: r.cause, answered: r.answeredIds })).sort((a, b) => String(a.since ?? '').localeCompare(String(b.since ?? '')));
}

/** The words of a turn for `dragsilk show`: "agent (replying to the owner's comment since 2026-12-29 14:06)". */
const turnWords = (t: TurnT): string => (t.cause === 'decision-answered' ? `agent: ${answeredWords(t)}` : t.who === 'agent' ? `agent: replying to the owner's comment${t.since ? ` (since ${stamp(t.since)})` : ''}` : t.cause === 'agent-reply' ? `owner: the agent replied${t.since ? ` (${stamp(t.since)})` : ''}` : `owner: waiting for the owner${t.since ? ` since ${stamp(t.since)}` : ''}`);

async function cmdList(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { severity: { type: 'string' }, open: { type: 'boolean' }, release: { type: 'string' }, initiative: { type: 'string' }, json: { type: 'boolean' }, about: { type: 'string' }, domain: { type: 'string' }, status: { type: 'string' }, edition: { type: 'string' }, state: { type: 'string' }, kind: { type: 'string' }, search: { type: 'string' }, turn: { type: 'string' } });
  const what = need(positionals[0], 'work|queue|decisions|items|bugs|initiatives|releases|comments|features|research|registry-initiatives');
  const json = values.json === true;
  const byId = (a: { id: string }, b: { id: string }): number => a.id.localeCompare(b.id);
  switch (what) {
    case 'work': {
      const d = await T.read<{ works: { id: string; title: string; stage: string; state: string; waitingOn: string | null; release: { id: string }[]; inRelease: { id: string }[]; builds: { id: string }[] }[] }>(
        `{ works { id title stage state waitingOn release { id } inRelease { id } builds { id } } }`,
      );
      const rows = [...d.works].filter((w) => inProject(w.inRelease[0]?.id ?? w.release[0]?.id)).sort(byId);
      const facts = await workFactsOf();
      if (json) return void process.stdout.write(j(rows.map((w) => ({ id: w.id, title: w.title, stage: w.stage, state: w.state, waiting_on: w.waitingOn, release: w.inRelease[0]?.id ?? w.release[0]?.id ?? null, item: w.builds[0]?.id ?? null, ...(facts.has(w.id) ? { idle: facts.get(w.id)!.idle, unmerged: facts.get(w.id)!.unmerged, merged_into: facts.get(w.id)!.mergedInto.map((m) => m.branch) } : {}) }))));
      say(pad(rows.map((w) => [w.id, w.inRelease[0]?.id ?? w.release[0]?.id ?? '', w.stage, w.state + (w.state === 'waiting' ? `:${w.waitingOn ?? ''}` : ''), w.builds[0]?.id ?? '-', w.title + (facts.get(w.id)?.idle ? `   [${idleWords(facts.get(w.id)!.idle!)}]` : '')])));
      return;
    }
    case 'items': {
      if (values.initiative !== undefined && values.initiative !== 'none' && !INITIATIVE_RE.test(values.initiative)) throw new TrackError(`--initiative "${values.initiative}" is not an initiative id (P-001, or none)`);
      const d = await T.read<{ roadmapBoard: { release: { id: string }; entries: { items: ItemLineT[] }[] }[] }>(
        `{ roadmapBoard { release { id } entries { items { id title status release initiative step } } } }`,
      );
      let items = d.roadmapBoard.flatMap((r) => r.entries.flatMap((e) => e.items));
      if (values.release) items = items.filter((i) => i.release === qualify(values.release!));
      items = items.filter((i) => inProject(i.release));
      if (values.initiative) items = items.filter((i) => (values.initiative === 'none' ? i.initiative === null : i.initiative === values.initiative));
      if (json) return void process.stdout.write(j(items.map((i) => ({ id: i.id, release: i.release, initiative: i.initiative, status: i.status, title: i.title }))));
      say(pad(items.map((i) => [i.id, i.release ?? '', i.initiative ?? '-', i.status, i.title])));
      return;
    }
    case 'initiatives': {
      const d = await T.read<{ initiativeBoard: { initiatives: SummaryT[]; loose: { release: string; items: ItemLineT[] }[] } }>(
        `{ initiativeBoard { initiatives { id title goal status counts { planned inProgress done dropped total k } releases { release count } workByState { state count } openDecisions { id } holdingBugs { id } }
           loose { release items { id } } } }`,
      );
      const b = d.initiativeBoard;
      if (json) return void process.stdout.write(j(b));
      say(pad(b.initiatives.map((p) => [p.id, p.status, countsText(p.counts), p.releases.map((r) => `${r.release}:${r.count}`).join(' ') || '-', p.workByState.map((w) => `${w.count} ${w.state}`).join(', ') || '-', `${p.openDecisions.length} open decisions`, `${p.holdingBugs.length} holding bugs`, p.title])));
      const loose = b.loose.reduce((n, r) => n + r.items.length, 0);
      say(`${loose} items are in no initiative${loose ? ` (${b.loose.map((r) => `${r.release}:${r.items.length}`).join(' ')}); dragsilk list items --initiative none` : ''}`);
      return;
    }
    case 'releases': {
      const d = await T.read<{ releaseBoard: ReleaseT[] }>(`{ releaseBoard { id title note kind status counts { planned inProgress done dropped total k } carriedBy heldBugCount workCount } }`);
      const names = checkoutNames();
      const rows = d.releaseBoard.filter((r) => inProject(r.id)).map((r) => ({ ...r, carriedBy: r.carriedBy.map((c) => names.get(c) ?? c) }));
      if (json) return void process.stdout.write(j(rows));
      say(pad(rows.map((r, n) => [String(n + 1), r.id, r.kind, r.status, `${r.counts.total} items`, r.carriedBy.join(',') || '-', r.heldBugCount ? `${r.heldBugCount} bugs hold it` : '-', r.title ?? ''])));
      return;
    }
    case 'decisions': {
      const turnFilter = values.turn === undefined ? null : oneOf(values.turn, ['owner', 'agent'] as const, '--turn');
      const d = await T.read<{ decisions: { id: string; title: string; status: string; recommends: { key: string }[]; turn: TurnT | null }[] }>(`{ decisions { id title status recommends { key } turn { who cause since commentId by } } }`);
      const ds = [...d.decisions].filter((x) => turnFilter === null || x.turn?.who === turnFilter).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
      if (json) return void process.stdout.write(j(ds.map((x) => ({ id: x.id, status: x.status, recommendation: x.recommends[0]?.key ?? null, turn: x.turn?.who ?? null, turn_since: x.turn?.since ?? null, turn_comment: x.turn?.commentId ?? null, title: x.title }))));
      say(pad(ds.map((x) => [x.id, x.status, x.recommends[0] ? `rec ${x.recommends[0].key}` : '-', x.turn ? `${x.turn.who} turn` : '-', x.title])));
      return;
    }
    case 'queue': {
      const d = await T.read<{ queues: { entriesConnection: { edges: { properties: { position: number }; node: { id: string; title: string } }[] } }[] }>(
        `{ queues(where: { id: { eq: "queue" } }) { entriesConnection { edges { properties { position } node { ... on Item { id title } ... on Bug { id title } } } } } }`,
      );
      const edges = [...(d.queues[0]?.entriesConnection.edges ?? [])].sort((a, b) => a.properties.position - b.properties.position);
      // the owner's comments that wait for an agent's reply (comment turns): the orchestrator reads them here, beside what to start next
      const agentTurn = await agentTurnRows();
      if (json) return void process.stdout.write(j([...edges.map((e, n) => ({ place: n + 1, id: e.node.id, title: e.node.title })), ...agentTurn.map((x) => ({ place: null, id: x.id, title: x.title, turn: 'agent', kind: x.kind, since: x.since, comment: x.commentId }))]));
      say(pad(edges.map((e, n) => [String(n + 1), e.node.id, e.node.title])));
      if (agentTurn.length > 0) {
        say('');
        say("Agent's turn: the owner commented and waits for a reply (answer with `dragsilk comment <id> \"...\"`), or answered the decision a work item waited on (do its next step)");
        say(pad(agentTurn.map((x) => [x.id, x.cause === 'decision-answered' ? `${x.kind}, ${x.answered.join(' and ')} answered` : x.kind, stamp(x.since ?? ''), x.title])));
      }
      return;
    }
    case 'bugs': {
      if (values.severity !== undefined) oneOf(values.severity, SEVERITIES, 'severity');
      const d = await T.read<{ bugs: { id: string; title: string; severity: string; status: string; found: string | null; ownerSeverity: string | null; severityPending: boolean; gone: boolean | null }[]; health: { bugSyncProblems: string[] } }>(
        `{ bugs(where: { NOT: { gone: { eq: true } } }) { id title severity status found ownerSeverity severityPending gone } health { bugSyncProblems } }`,
      );
      const rows = d.bugs
        .filter((r) => (!values.severity || r.severity === values.severity) && (!values.open || r.status === 'open'))
        .sort((a, b) => (RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9) || String(b.found ?? '').localeCompare(String(a.found ?? '')) || b.id.localeCompare(a.id));
      if (json) return void process.stdout.write(j(rows.map((r) => ({ id: r.id, severity: r.severity, owner_severity: r.ownerSeverity, status: r.status, title: r.title }))));
      say(pad(rows.map((r) => [r.id, r.severity + (r.severityPending ? `->${r.ownerSeverity}` : ''), r.status, r.title])));
      say(`${rows.length} bugs (${d.health.bugSyncProblems.length} malformed files; from the tracker's last bug sync)`);
      return;
    }
    case 'comments':
      return listComments(values.about, json);
    case 'features':
      return listFeatures({ domain: values.domain, status: values.status, edition: values.edition, search: values.search }, json);
    case 'research':
      return listResearch({ about: values.about, state: values.state, kind: values.kind, search: values.search }, json);
    case 'registry-initiatives':
      return listRegistryInitiatives(json);
    default:
      throw new Usage(`unknown list "${what}" (work, queue, decisions, items, bugs, initiatives, releases, comments, features, research, registry-initiatives)`);
  }
}

// ---- orchestrator ----

async function cmdNew(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, {
    title: { type: 'string' },
    release: { type: 'string' },
    item: { type: 'string', multiple: true },
    from: { type: 'string' },
    group: { type: 'string' },
    body: { type: 'string' },
    goal: { type: 'string' },
    summary: { type: 'string' },
    context: { type: 'string' },
  });
  const what = need(positionals[0], 'work|item|initiative');
  const title = need(values.title, '--title');
  if (values.group !== undefined) throw new TrackError(GROUP_GONE);
  if (what === 'work') {
    const slug = need(positionals[1], 'work slug');
    const from = values.from;
    if (from !== undefined && !BUG_RE.test(from) && !ITEM_RE.test(from)) throw new TrackError(`--from "${from}" is not a BUG- or I- id`);
    if (values.item === undefined && from === undefined && values.release === undefined) throw new TrackError('work builds an item: give --item I-… (dragsilk list items), or --from BUG-… for a bug an item covers');
    const r = await T.write({
      command: `new work ${slug}`,
      mutation: 'newWork',
      variables: { id: slug, title, ...(values.release !== undefined ? { release: qualify(values.release) } : {}), ...(values.item !== undefined ? { item: values.item[0] } : {}), ...(from ? { from } : {}), ...(values.summary !== undefined ? { summary: values.summary } : {}), ...(values.context !== undefined ? { context: values.context } : {}) },
      by: 'orchestrator',
    });
    if (!r.queued) {
      say(`created work ${slug}${from ? ` (started from ${from}, removed from the queue)` : ''}`);
      if (r.done.message) process.stderr.write(`dragsilk: ${r.done.message}\n`);
    }
  } else if (what === 'item') {
    const release = qualify(need(values.release, '--release'));
    const r = await T.write({
      command: `new item "${title.slice(0, 50)}"`,
      mutation: 'addItem',
      variables: { title, release, ...(values.body ? { description: values.body } : {}), ...(values.summary !== undefined ? { summary: values.summary } : {}), ...(values.context !== undefined ? { context: values.context } : {}) },
      by: 'orchestrator',
    });
    if (!r.queued) say(r.done.id ?? '');
  } else if (what === 'initiative') {
    const r = await T.write({
      command: `new initiative "${title.slice(0, 50)}"`,
      mutation: 'newInitiative',
      variables: { title, ...(values.goal !== undefined ? { goal: values.goal } : {}), ...(values.item && values.item.length ? { items: values.item } : {}), ...(values.summary !== undefined ? { summary: values.summary } : {}), ...(projectHint() && !(values.item && values.item.length) ? { project: projectHint()!.project } : projectFlag && projectFlag !== 'all' ? { project: projectFlag } : {}) },
      by: 'orchestrator',
    });
    if (!r.queued) say(r.done.id ?? '');
  } else throw new Usage(`unknown "new ${what}" (work, item, initiative)`);
}

interface FeedChange {
  ownerN: number;
  at: string;
  action: string;
  summary: string;
  device: string | null;
  pickedUpAt: string | null;
  undone: boolean | null;
  changed: { __typename: string; id: string }[];
}

interface MoveT {
  item: string;
  fromRelease: string | null;
  toRelease: string | null;
  fromInitiative: string | null;
  toInitiative: string | null;
}

type Reader = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

interface FeedRows {
  rows: FeedChange[];
  movesBy: Map<number, MoveT[]>;
  workOf: Map<string, string[]>;
}

/** The owner's changes (`all`, or the ones not acknowledged), cut by `keep`, with what each did to each item. `dragsilk feed` and `dragsilk wait` print the same. */
async function loadFeed(read: Reader, all: boolean, keep: (rows: FeedChange[]) => Promise<FeedChange[]> = async (r) => r): Promise<FeedRows> {
  const d = await read<{ ownerChanges: FeedChange[] }>(
    `query($all: Boolean) { ownerChanges(all: $all) { ownerN at action summary device pickedUpAt undone changed { __typename ... on Item { id } ... on Work { id } ... on Bug { id } ... on Decision { id } ... on Evidence { id } ... on Release { id } ... on Option { id } ... on Queue { id } ... on Initiative { id } } } }`,
    { all },
  );
  const rows = await keep(d.ownerChanges);
  // what each change did to each item, and the work that follows those items (review 9, 15)
  const movesBy = new Map<number, MoveT[]>();
  const workOf = new Map<string, string[]>();
  if (rows.length > 0) {
    const h = await read<{ ownerHistory: { ownerN: number; moves: MoveT[] }[] }>(`{ ownerHistory(limit: 500) { ownerN moves { item fromRelease toRelease fromInitiative toInitiative } } }`);
    for (const r of h.ownerHistory) if (r.moves.length) movesBy.set(r.ownerN, r.moves);
    const moved = new Set(rows.flatMap((r) => (movesBy.get(r.ownerN) ?? []).map((m) => m.item)));
    if (moved.size > 0) {
      const w = await read<{ works: { id: string; stage: string; state: string; builds: { id: string }[] }[] }>(`{ works { id stage state builds { id } } }`);
      for (const x of w.works) for (const b of x.builds) if (moved.has(b.id)) workOf.set(b.id, [...(workOf.get(b.id) ?? []), `${x.id} · ${x.stage} · ${x.state}`]);
    }
  }
  return { rows, movesBy, workOf };
}

function feedMoves(f: FeedRows, c: FeedChange): { item: string; line: string; work: string[] }[] {
  return (f.movesBy.get(c.ownerN) ?? []).map((m) => ({
    item: m.item,
    line: m.fromRelease !== m.toRelease ? `${m.item} ${m.fromRelease ?? '-'} → ${m.toRelease ?? '-'}` : `${m.item} ${m.fromInitiative ?? 'no initiative'} → ${m.toInitiative ?? 'no initiative'}`,
    work: f.workOf.get(m.item) ?? [],
  }));
}

const feedJson = (f: FeedRows): unknown[] => f.rows.map((c) => ({ owner_n: c.ownerN, at: c.at, action: c.action, summary: c.summary, device: c.device, acknowledged: c.pickedUpAt !== null, undone: c.undone === true, changed: c.changed.map((x) => x.id), moves: feedMoves(f, c) }));

function feedLines(f: FeedRows): string[] {
  const out: string[] = [];
  for (const c of f.rows) {
    out.push(`#${c.ownerN} ${c.at} ${c.action} ${c.changed[0]?.id ?? ''}${c.pickedUpAt ? ' [acked]' : ''}${c.undone ? ' [UNDONE by the owner: revert what you did for it]' : ''}\n    ${c.summary}${c.device ? ` (made on ${c.device})` : ''}`);
    for (const m of feedMoves(f, c)) {
      out.push(`    ${m.line}`);
      for (const w of m.work) out.push(`      work follows: ${w}`);
    }
  }
  return out;
}

async function cmdFeed(argv: string[]): Promise<void> {
  const { values } = opts(argv, { all: { type: 'boolean' }, json: { type: 'boolean' } });
  const f = await loadFeed((q, v) => T.read(q, v), values.all === true);
  if (values.json) {
    process.stdout.write(j(feedJson(f)));
    return;
  }
  if (f.rows.length === 0) return say(values.all ? '(no changes yet)' : '(nothing new from the owner)');
  for (const l of feedLines(f)) say(l);
}

const WAIT_ABOUT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

/** `dragsilk wait [--for decision|feed|comment|any] [--about <id>]... [--timeout <seconds>] [--json]`: see PROTOCOL.md. 0 something to read, 2 timeout, 4 unreachable, 130/143 stopped by SIGINT/SIGTERM. */
async function cmdWait(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { for: { type: 'string' }, about: { type: 'string', multiple: true }, timeout: { type: 'string' }, json: { type: 'boolean' } });
  if (positionals.length > 0) throw new Usage(`wait takes no argument "${positionals[0]!.slice(0, 40)}" (use --about <id>)`);
  const what = values.for ?? 'any';
  if (what !== 'decision' && what !== 'feed' && what !== 'comment' && what !== 'any') throw new Usage(`--for "${what.slice(0, 20)}" is not decision, feed, comment or any`);
  const about = values.about ?? [];
  for (const a of about) if (!WAIT_ABOUT_RE.test(a)) throw new Usage(`--about "${a.slice(0, 40)}" is not a record id (W140, a work slug, I-012)`);
  let timeoutMs: number | null = null;
  if (values.timeout !== undefined) {
    const sec = Number(values.timeout);
    if (!Number.isFinite(sec) || sec <= 0 || sec > 2_000_000) throw new Usage(`--timeout "${values.timeout.slice(0, 20)}" is not a number of seconds above 0`);
    timeoutMs = Math.round(sec * 1000);
  }
  const asJson = values.json === true;
  const about_ = new Set(about);
  const isDecision = (c: FeedChange): boolean => c.action.startsWith('decision.') || c.changed.some((x) => x.__typename === 'Decision' || x.__typename === 'Option');
  const decisionIdsOf = (c: FeedChange): string[] => c.changed.filter((x) => x.__typename === 'Decision' || x.__typename === 'Option').map((x) => x.id.split('/')[0]!);
  const askedDecisions = about.filter((a) => DECISION_RE.test(a));

  /** The text to print when something is waiting for the reader now, else null. It changes nothing: `wait` never acknowledges. */
  const check = async (base: string, stop: AbortSignal): Promise<string | null> => {
    const read: Reader = async <R>(q: string, v: Record<string, unknown> = {}) => {
      try {
        return await runQuery<R>(base, q, v, WAIT_MS, stop);
      } catch (e) {
        if (e instanceof NotReachable) throw e;
        throw new TrackError(e instanceof Error ? e.message : String(e));
      }
    };
    // an entry is about a record when it touched it, or (a decision) when the decision was asked about it (`dragsilk ask --about <slug>`)
    const keep = async (rows: FeedChange[]): Promise<FeedChange[]> => {
      const kindOk = rows.filter((c) => (what !== 'decision' || isDecision(c)) && (what !== 'comment' || c.action === 'comment'));
      if (about_.size === 0) return kindOk;
      const decisionIds = [...new Set(kindOk.flatMap(decisionIdsOf))];
      const aboutOf = new Map<string, string[]>();
      if (decisionIds.length > 0) {
        const d = await read<{ decisions: { id: string; about: { id: string }[] }[] }>(`query($ids: [ID!]) { decisions(where: { id: { in: $ids } }) { id about { __typename ... on Work { id } ... on Item { id } ... on Bug { id } } } }`, { ids: decisionIds });
        for (const x of d.decisions) aboutOf.set(x.id, x.about.map((a) => a.id));
      }
      return kindOk.filter((c) => c.changed.some((x) => about_.has(x.id) || about_.has(x.id.split('/')[0]!)) || decisionIdsOf(c).some((id) => (aboutOf.get(id) ?? []).some((a) => about_.has(a))));
    };
    const f = await loadFeed(read, false, keep);
    // a decision named with --about that is answered already (its feed entry may be acknowledged long ago): that counts, unless --for feed
    const answered: { id: string; answer: string | null; answerNote: string | null; answeredAt: string | null }[] = [];
    if (what !== 'feed' && what !== 'comment' && askedDecisions.length > 0) {
      const d = await read<{ decisions: { id: string; status: string; answer: string | null; answerNote: string | null; answeredAt: string | null }[] }>(
        `query($ids: [ID!]) { decisions(where: { id: { in: $ids } }) { id status answer answerNote answeredAt } }`,
        { ids: askedDecisions },
      );
      const inFeed = new Set(f.rows.flatMap((c) => c.changed.map((x) => x.id.split('/')[0]!)));
      for (const x of d.decisions) if (x.status === 'answered' && !inFeed.has(x.id)) answered.push(x);
    }
    if (f.rows.length === 0 && answered.length === 0) return null;
    if (asJson) return j([...feedJson(f), ...answered.map((x) => ({ decision: x.id, status: 'answered', answer: x.answer, answer_note: x.answerNote, answered_at: x.answeredAt }))]);
    return [...feedLines(f), ...answered.map((x) => `${x.id} answered ${x.answeredAt ?? ''}: ${x.answer ? `option ${x.answer}` : 'a free answer'}${x.answerNote ? `, "${x.answerNote}"` : ''} (already answered)`)].join('\n') + '\n';
  };

  const stop = new AbortController();
  const onSignal = (sig: string) => () => stop.abort(sig);
  const onInt = onSignal('SIGINT');
  const onTerm = onSignal('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  let outcome;
  try {
    outcome = await runWait({ ...WAIT_DEFAULTS, timeoutMs }, { locate: async () => (await findServer(env.url, { homeId: homeIdOf(env.homeDir), firstPort: T.config.port ?? PORT_MIN })).base, check }, stop.signal);
  } finally {
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
  }
  switch (outcome.kind) {
    case 'found':
      process.stdout.write(outcome.text);
      return;
    case 'timeout':
      if (asJson) process.stdout.write('[]\n');
      (asJson ? process.stderr : process.stdout).write(`nothing from the owner within ${values.timeout} seconds\n`);
      process.exitCode = 2;
      return;
    case 'unreachable':
      process.stderr.write(`dragsilk: the tracker is not reachable (${outcome.why}; ${outcome.attempts} attempt${outcome.attempts === 1 ? '' : 's'}). Start it with: pnpm start (in the code folder ${repoRoot})\n`);
      process.exitCode = 4;
      return;
    case 'stopped':
      process.exitCode = outcome.signal === 'SIGINT' ? 130 : 143;
      return;
  }
}

async function cmdInitiative(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { title: { type: 'string' }, goal: { type: 'string' }, status: { type: 'string' }, 'repo-slug': { type: 'string' }, 'no-repo-slug': { type: 'boolean' } });
  const id = need(positionals[0], 'initiative id');
  if (!INITIATIVE_RE.test(id)) throw new TrackError(`"${id}" is not an initiative id (P-001; dragsilk list initiatives)`);
  if (values['repo-slug'] !== undefined || values['no-repo-slug'] === true) {
    if (values['repo-slug'] !== undefined && values['no-repo-slug'] === true) throw new Usage('give --repo-slug or --no-repo-slug, not both');
    const slug = values['no-repo-slug'] === true ? null : values['repo-slug']!;
    const r0 = await T.write({ command: `initiative ${id} --repo-slug ${slug ?? 'none'}`, mutation: 'setInitiativeRepoSlug', variables: { id, slug }, by: null });
    if (!r0.queued) say(r0.done.message ?? `${id}: ${slug ? `registry initiative ${slug}` : 'no registry initiative'}`);
    if (values.title === undefined && values.goal === undefined && values.status === undefined) return;
  }
  if (values.title === undefined && values.goal === undefined && values.status === undefined) throw new Usage('give at least one of --title --goal --status --repo-slug');
  if (values.status !== undefined) oneOf(values.status, ['active', 'paused', 'done', 'dropped'] as const, 'status');
  const r = await T.write({
    command: `initiative ${id}`,
    mutation: 'editInitiative',
    variables: { id, ...(values.title !== undefined ? { title: values.title } : {}), ...(values.goal !== undefined ? { goal: values.goal } : {}), ...(values.status !== undefined ? { status: values.status } : {}) },
    by: 'orchestrator',
  });
  if (!r.queued) say(`${id}: updated`);
}

async function cmdAck(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { all: { type: 'boolean' }, note: { type: 'string' } });
  if (!values.all && positionals.length === 0) throw new Usage('give change numbers or --all');
  const ns = values.all
    ? undefined
    : positionals.map((p) => {
        const n = Number(p.replace(/^#/, ''));
        if (!Number.isInteger(n)) throw new TrackError(`no change numbered "${p}"`);
        return n;
      });
  const r = await T.write({
    command: values.all ? 'ack --all' : `ack ${positionals.join(' ')}`,
    mutation: 'acknowledge',
    variables: { ...(ns ? { ownerNs: ns } : { all: true }), ...(values.note !== undefined ? { note: values.note } : {}) },
    by: 'orchestrator',
  });
  if (!r.queued) say(r.done.message ?? 'acknowledged 0 changes');
}

async function cmdItem(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { status: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, file: { type: 'string' }, release: { type: 'string' }, group: { type: 'string' }, initiative: { type: 'string' } });
  const id = need(positionals[0], 'item id');
  if (values.group !== undefined) throw new TrackError(GROUP_GONE);
  if (values.initiative !== undefined) {
    const init = values.initiative;
    if (init !== 'none' && !INITIATIVE_RE.test(init)) throw new TrackError(`--initiative "${init}" is not an initiative id (P-001, or none: dragsilk list initiatives)`);
    const rest = argv.filter((a, k) => !(a === '--initiative' || argv[k - 1] === '--initiative' || a.startsWith('--initiative=')));
    const r0 = await T.write({ command: `item ${id} --initiative ${init}`, mutation: 'setItemInitiative', variables: { id, initiative: init === 'none' ? null : init }, by: 'orchestrator' });
    if (!r0.queued) say(r0.done.change ? `${id}: ${init === 'none' ? 'in no initiative' : `in ${init}`}` : (r0.done.message ?? `${id}: unchanged`));
    if (rest.filter((a) => a !== id).length > 0) return cmdItem(rest);
    return;
  }
  const status = values.status !== undefined ? oneOf(values.status, ITEM_STATUSES, 'status') : undefined;
  let description = values.description;
  if (values.file !== undefined) {
    if (description !== undefined) throw new Usage('give --description or --file, not both');
    if (!existsSync(values.file)) throw new TrackError(`file not found: ${values.file}`);
    if (statSync(values.file).size > MAX_NOTE_FILE_BYTES) throw new TrackError(`${values.file} is larger than 1 MB`);
    description = readFileSync(values.file, 'utf8');
  }
  let release = values.release;
  if (release !== undefined && !release.includes('@')) {
    // the project of the item itself (the record the command names), else the one the folder or settings say
    const pr = await T.read<{ projectOf: string | null }>(`query($id: ID!) { projectOf(id: $id) }`, { id });
    release = pr.projectOf ? `${pr.projectOf}@${release}` : qualify(release);
  }
  const others = { title: values.title, description, release };
  const given = Object.entries(others).filter(([, v]) => v !== undefined);
  if (status === undefined && given.length === 0) throw new Usage('give at least one of --status --title --description --file --release --initiative');
  if (given.length === 0 && status !== undefined) {
    const r = await T.write({ command: `item ${id} --status ${status}`, mutation: 'setItemStatus', variables: { id, status }, by: 'orchestrator' });
    if (!r.queued) say(`${id}: ${status}`);
    return;
  }
  const r = await T.write({
    command: `item ${id} ${given.map(([k]) => k).concat(status ? ['status'] : []).join(' ')}`,
    mutation: 'editItem',
    variables: { id, ...Object.fromEntries(given), ...(status ? { status } : {}) },
    by: 'orchestrator',
  });
  if (!r.queued) say(`${id}: updated (${given.map(([k]) => k).concat(status ? ['status'] : []).join(', ')})`);
}

async function cmdLink(argv: string[], on: boolean): Promise<void> {
  const { positionals } = opts(argv, {});
  const item = need(positionals[0], 'item id');
  const target = need(positionals[1], 'work slug, BUG- id or W id');
  if (!ITEM_RE.test(item)) throw new TrackError(`"${item}" is not an item id (I-001)`);
  const isWork = shapeOf(target) === 'work';
  const r = await T.write({
    command: `${on ? 'link' : 'unlink'} ${item} ${target}`,
    mutation: on ? 'linkItem' : 'unlinkItem',
    variables: { id: item, target },
    by: null,
    ...(isWork ? { byFromWork: target } : {}),
  });
  if (!r.queued) say(`${item}: ${on ? 'linked' : 'unlinked'} ${target}`);
}

async function cmdArchive(argv: string[], archive: boolean): Promise<void> {
  const { positionals } = opts(argv, {});
  const id = need(positionals[0], 'record id');
  const r = await T.write({ command: `${archive ? 'archive' : 'restore'} ${id}`, mutation: archive ? 'archive' : 'restore', variables: { id }, by: 'orchestrator' });
  if (!r.queued) say(`${id}: ${archive ? 'archived' : 'restored'}`);
}

async function cmdDecision(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, {
    d: { type: 'string' },
    answer: { type: 'string' },
    note: { type: 'string' },
    question: { type: 'string' },
    option: { type: 'string', multiple: true },
    rec: { type: 'string' },
    context: { type: 'string' },
    'context-file': { type: 'string' },
    reopen: { type: 'boolean' },
    why: { type: 'string' },
  });
  const id = need(positionals[0], 'decision id');
  if (!DECISION_RE.test(id)) throw new TrackError(`"${id}" is not a decision id (W<number>)`);
  // a recommendation changed on its own: needs a reason, goes through recommendDecision (history, a comment for the owner). With --question/--option/--context/--reopen it is part of an edit.
  const recOnly = values.rec !== undefined && values.question === undefined && values.option === undefined && values.context === undefined && values['context-file'] === undefined && values.reopen !== true;
  if (values.why !== undefined && !recOnly) throw new Usage('--why goes with --rec <option> on its own: dragsilk decision <W-id> --rec <option> --why "<reason>"');
  if (recOnly && (values.d !== undefined || values.answer !== undefined)) throw new Usage('change the recommendation (--rec --why) in one command and log or answer the decision in another');
  if (recOnly && (values.why === undefined || values.why.trim() === '')) throw new Usage('changing the recommendation needs a reason: dragsilk decision <W-id> --rec <option> --why "<reason>"');
  const editing = !recOnly && (values.question !== undefined || values.option !== undefined || values.rec !== undefined || values.context !== undefined || values['context-file'] !== undefined || values.reopen === true);
  if (values.d === undefined && values.answer === undefined && !editing && !recOnly) throw new Usage('give --d <D-number>, --answer <key> --note "...", or what to change (--question --option --rec --context --reopen)');
  if (editing && (values.d !== undefined || values.answer !== undefined)) throw new Usage('edit a decision (--question --option --rec --context --reopen) in one command and log or answer it in another');
  if (recOnly) {
    const was = await T.read<{ decisions: { recommends: { key: string }[] }[] }>(`query($id: ID!) { decisions(where: { id: { eq: $id } }) { recommends { key } } }`, { id }).catch(() => null);
    const r = await T.write({ command: `decision ${id} --rec ${values.rec}`, mutation: 'recommendDecision', variables: { id, option: values.rec, why: values.why }, by: 'orchestrator' });
    if (!r.queued) say(`${id}: recommendation changed${was?.decisions[0] ? ` from ${was.decisions[0].recommends[0]?.key ?? 'none'}` : ''} to ${values.rec}`);
    return;
  }
  if (values.answer !== undefined) {
    const by = OWNER_BY_COMMENT;
    const note = values.note && values.note !== by ? values.note : '';
    const r = await T.write({ command: `decision ${id} --answer ${values.answer || '(free)'}`, mutation: 'answerDecision', variables: { id, answer: values.answer, ...(note ? { note } : {}) }, by });
    if (!r.queued) say(`${id}: answered ${values.answer || '(free note)'}`);
  }
  if (values.d !== undefined) {
    if (!/^D\d+$/.test(values.d)) throw new TrackError(`"${values.d}" is not a D-number (D672)`);
    const r = await T.write({ command: `decision ${id} --d ${values.d}`, mutation: 'logDecision', variables: { id, d: values.d }, by: 'orchestrator' });
    if (!r.queued) say(`${id}: logged as ${values.d}`);
  }
  if (editing) {
    let context = values.context;
    if (values['context-file'] !== undefined) {
      if (context !== undefined) throw new Usage('give --context or --context-file, not both');
      const f = values['context-file'];
      if (!existsSync(f)) throw new TrackError(`file not found: ${f}`);
      if (statSync(f).size > MAX_NOTE_FILE_BYTES) throw new TrackError(`${f} is larger than 1 MB`);
      context = readFileSync(f, 'utf8');
    }
    const given = (values.option ?? []).map(parseOption);
    let options: { key: string; text: string }[] | undefined;
    if (given.length > 0) {
      // the options given are merged into the decision's own: a key that is there changes, a new key is added, "a=" removes a
      const cur = await T.read<{ decisions: { options: { key: string; text: string; position: number }[] }[] }>(`query($id: ID!) { decisions(where: { id: { eq: $id } }) { options { key text position } } }`, { id });
      if (!cur.decisions[0]) throw new TrackError(`unknown decision ${id}`);
      const map = new Map([...cur.decisions[0].options].sort((a, b) => a.position - b.position).map((o) => [o.key, o.text] as const));
      for (const g of given) {
        if (g.text === '') map.delete(g.key);
        else map.set(g.key, g.text);
      }
      options = [...map].map(([key, text]) => ({ key, text }));
    }
    const r = await T.write({
      command: `decision ${id} edit`,
      mutation: 'editDecision',
      variables: {
        id,
        ...(values.question !== undefined ? { title: values.question } : {}),
        ...(options ? { options } : {}),
        ...(values.rec !== undefined ? { recommendation: values.rec } : {}),
        ...(context !== undefined ? { context } : {}),
        ...(values.reopen ? { reopen: true } : {}),
      },
      by: 'orchestrator',
    });
    if (!r.queued) say(`${id}: edited${values.reopen ? ' and reopened' : ''}${r.done.change ? '' : ''}`);
  }
}

/** `dragsilk info [--json] [--operations]`: what the information endpoint (GET /api/info) says: the same page an agent reads. */
/** `dragsilk mcp`: the MCP server on stdio (I-116, src/mcp/). Loaded only for this command; stdout is the protocol. */
async function cmdMcp(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { agent: { type: 'string' }, session: { type: 'string' } });
  if (positionals.length) throw new Usage(`mcp takes no arguments, not "${positionals[0]!.slice(0, 40)}"`);
  const m = await import('../src/mcp/command.ts');
  const session = values.session ?? process.env['DRAGSILK_SESSION'] ?? null; // read here, once: src/env.ts gains it with I-120
  await plain(() => m.runMcp({ config: T.config, url: env.url, port: T.config.port ?? PORT_MIN, homeId: homeIdOf(env.homeDir), by: values.agent ?? env.by ?? 'agent', session, cli: T }));
}

async function cmdInfo(argv: string[]): Promise<void> {
  const { values } = opts(argv, { json: { type: 'boolean' }, operations: { type: 'boolean' } });
  const base = await T.server();
  if (!base) throw new Unreachable(T.reason);
  let text: string;
  try {
    const res = await fetch(`${base}/api/info`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (res.status !== 200) throw new TrackError(`the tracker answered ${res.status} for /api/info`);
    text = await res.text();
  } catch (e) {
    if (e instanceof TrackError) throw e;
    throw new Unreachable(`no answer from ${base}`);
  }
  if (values.json === true) return void process.stdout.write(`${text}\n`);
  const i = JSON.parse(text) as { graphql: { url: string; method: string }; authentication: Record<string, string>; schema: { sdl: string }; operations: { name: string; kind: string; example: string }[]; rules: string[] };
  say(`GraphQL: ${i.graphql.method} ${i.graphql.url}`);
  say(`Authentication: ${i.authentication['password']} ${i.authentication['required']}`);
  say(`Who you are: ${i.authentication['whoYouAre']}`);
  say(`Schema: ${i.schema.sdl}`);
  say(`${i.operations.length} operations (dragsilk info --operations lists them with an example); ${i.rules.length} rules (dragsilk info --json has them all)`);
  if (values.operations === true) for (const o of i.operations) say(`  ${o.kind.padEnd(8)} ${o.name}\n    ${o.example}`);
}

/** `dragsilk set <id> [--summary "…"] [--context "Where it comes from: … Why it matters: …"]`. */
async function cmdSet(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { summary: { type: 'string' }, context: { type: 'string' }, replace: { type: 'boolean' } });
  const id = need(positionals[0], 'record id');
  if (values.summary === undefined && values.context === undefined) throw new Usage('give --summary, --context or both');
  const r = await T.write({
    command: `set ${id}`,
    mutation: 'setSummary',
    variables: { id, ...(values.summary !== undefined ? { summary: values.summary } : {}), ...(values.context !== undefined ? { context: values.context } : {}), ...(values.replace === true ? { replace: true } : {}) },
    by: null,
  });
  if (!r.queued) say(r.done.change ? r.done.change.summary : (r.done.message ?? `${id}: unchanged`));
}


// ---- test knowledge (S1): runs, causes, bugs by finder, the report ----

const LEVELS = ['slice', 'merge', 'batch', 'release', 'on-demand'] as const;
const CAUSE_CLASSES_CLI = ['product', 'test', 'infra-memory', 'infra-port', 'infra-container', 'infra-other', 'operator', 'voided', 'unknown'] as const;
const sinceOf = (v: string | undefined): string | undefined => {
  if (v === undefined) return undefined;
  const r = parseSince(v);
  if ('error' in r) throw new Usage(r.error);
  return r.iso;
};
/** `--project` / DRAGSILK_PROJECT narrow the runs; the folder does not (a run is of the project's repository whatever folder you stand in). */
const runsProject = (): string | null => (projectFlag === 'all' ? null : (projectFlag ?? env.project));

async function cmdRuns(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { since: { type: 'string' }, level: { type: 'string' }, machine: { type: 'string' }, failed: { type: 'boolean' }, unclassified: { type: 'boolean' }, limit: { type: 'string' }, json: { type: 'boolean' } });
  if (positionals.length > 0) throw new Usage(`runs takes no argument "${positionals[0]!.slice(0, 40)}"`);
  if (values.level !== undefined) oneOf(values.level, LEVELS, 'level');
  const limit = values.limit === undefined ? 50 : Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Usage('--limit is a whole number from 1 to 1000');
  const since = sinceOf(values.since);
  const d = await T.read<{ runs: RunsList }>(
    `query($since: String, $level: String, $machine: String, $failed: Boolean, $unclassified: Boolean, $project: String, $limit: Int) { runs(since: $since, level: $level, machine: $machine, failed: $failed, unclassified: $unclassified, project: $project, limit: $limit) {
       total wallMs message asOf { inbox runs lastImportAt notRecorded machines { machine newestRunAt tool level commit tree } }
       rows { id machine runId tool level result startedAt finishedAt durationMs commit tree dirty failedStage failedAt narrowed workers timeToFirstFailureMs project cause { class scope stage signature bug note by at } } } }`,
    { since: since ?? null, level: values.level ?? null, machine: values.machine ?? null, failed: values.failed === true, unclassified: values.unclassified === true, project: runsProject(), limit },
    LONG_WAIT_MS,
  );
  if (values.json) process.stdout.write(j(d.runs));
  else say(runsText(d.runs));
}

const RUN_RAW_FIELDS = 'rawState rawBytes rawWholeBytes rawSha256 rawAt rawFiles { name bytes }';

/**
 * `dragsilk run raw <run> [--file <name>] [--out <folder>]`: unpack the raw report file of a run on THIS machine. It reads the archive folder
 * of the data directory itself and never asks the server for content (no route serves it: the raw files are unredacted). It checks the hash
 * (the identity file's and the graph's), refuses a name that would leave the folder and a file that already exists, and prints names and sizes only.
 */
async function cmdRunRaw(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { file: { type: 'string' }, out: { type: 'string' } });
  const run = need(positionals[0], 'run (machine/runId, or a run id)');
  if (positionals.length > 1) throw new Usage('run raw takes one run');
  const { machine, runId } = splitRun(run);
  const d = await T.read<{ run: { archiveFolder: string | null; run: { id: string; rawState: string; rawSha256: string | null; rawFiles: { name: string; bytes: number }[] } } | null }>(
    `query($machine: String, $runId: String!) { run(machine: $machine, runId: $runId) { archiveFolder run { id machine rawState rawSha256 ${RUN_RAW_FIELDS} } } }`,
    { machine, runId },
  );
  if (d.run === null) throw new TrackError(`no run "${run.slice(0, 80)}"; list them with: dragsilk runs`);
  const r = d.run.run;
  if (r.rawState !== 'kept') throw new TrackError(r.rawState === 'over-limit' ? `${r.id}: the raw files were over the size limit (runs_raw_max_mb) and are not kept` : `${r.id}: no raw report (archived before raw reports were kept; dragsilk tests archive-raw --missing adds it when the run is still in the inbox)`);
  const [m, f] = (d.run.archiveFolder ?? '').split('/');
  if (!m || !f) throw new TrackError(`${r.id}: the archive folder of the run is not known`);
  const out = values.out !== undefined ? resolve(values.out) : undefined;
  const got = await plain(() => extractRaw({ runsDir: join(env.dataDir, 'runs'), machine: m, folder: f, out, only: values.file, expectSha: r.rawSha256 }));
  say([`${r.id}: unpacked into ${got.out}`, ...got.written.map((w) => `  ${w.name}  ${w.bytes} bytes`), 'These files are unredacted (they can hold tokens, statement text and home-folder paths): keep them on this machine and delete the folder when you are done.'].join('\n'));
}

async function cmdRun(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (sub === 'raw') return cmdRunRaw(argv.slice(1));
  if (sub === 'cause' || sub === 'void') {
    const isVoid = sub === 'void';
    const { values, positionals } = opts(argv.slice(1), { stage: { type: 'string' }, signature: { type: 'string' }, bug: { type: 'string' }, note: { type: 'string' }, accept: { type: 'boolean' }, remove: { type: 'boolean' } });
    if (values.accept) throw new TrackError('--accept takes a suggested cause, and the tracker makes no suggestions yet (they come in S3). Give the class: dragsilk run cause <run> <class>');
    const run = need(positionals[0], 'run (machine/runId, or a run id)');
    if (values.remove) {
      if (isVoid || positionals.length > 1) throw new Usage('run cause <machine/runId> --remove [--stage <id>] [--signature <sig>]');
      const { machine, runId } = splitRun(run);
      const r = await T.write({ command: `run cause ${run} --remove`, mutation: 'setRunCause', variables: { machine, runId, remove: true, ...(values.stage !== undefined ? { stage: values.stage } : {}), ...(values.signature !== undefined ? { signature: values.signature } : {}) }, by: null });
      if (!r.queued) say(r.done.change ? r.done.change.summary : (r.done.message ?? `${run}: cause removed`));
      return;
    }
    const cls = isVoid ? 'voided' : oneOf(need(positionals[1], 'cause class'), CAUSE_CLASSES_CLI, 'class');
    if (positionals.length > (isVoid ? 1 : 2)) throw new Usage(`run ${sub} takes ${isVoid ? 'a run' : 'a run and a class'}`);
    if (isVoid && !values.note) throw new Usage('run void needs --note "why the record does not count"');
    const { machine, runId } = splitRun(run);
    const r = await T.write({
      command: `run ${sub} ${run}${isVoid ? '' : ` ${cls}`}`,
      mutation: 'setRunCause',
      variables: { machine, runId, class: cls, ...(values.stage !== undefined ? { stage: values.stage } : {}), ...(values.signature !== undefined ? { signature: values.signature } : {}), ...(values.bug !== undefined ? { bug: values.bug } : {}), ...(values.note !== undefined ? { note: values.note } : {}) },
      by: null,
    });
    if (!r.queued) say(r.done.change ? r.done.change.summary : (r.done.message ?? `${run}: ${cls}`));
    return;
  }
  const { values, positionals } = opts(argv, { json: { type: 'boolean' } });
  const run = need(positionals[0], 'run (machine/runId, or a run id)');
  if (positionals.length > 1) throw new Usage('run takes one run');
  const { machine, runId } = splitRun(run);
  const d = await T.read<{ run: RunPage | null }>(
    `query($machine: String, $runId: String!) { run(machine: $machine, runId: $runId) {
       commitKnown source failuresCapped notRecorded archiveFolder rawSince asOf { inbox runs lastImportAt notRecorded machines { machine newestRunAt tool level commit tree } }
       run { id machine runId tool level result startedAt finishedAt durationMs commit tree dirty failedStage failedAt narrowed workers timeToFirstFailureMs project ${RUN_RAW_FIELDS} cause { class scope stage signature bug note by at } }
       stages { stage tier status whyKind whyText startedAt durationMs queueMs failedAt countsRecorded ran passed failed skipped flaky heldFailing }
       failures { stage tier file title project outcome errorLine signature attempt durationMs retriedBy pixels ratio }
       causes { class scope stage signature bug note by at } } }`,
    { machine, runId },
  );
  if (d.run === null) throw new TrackError(`no run "${run.slice(0, 80)}"; list them with: dragsilk runs`);
  if (values.json) process.stdout.write(j(d.run));
  else say(runText(d.run));
}

async function cmdBugs(argv: string[]): Promise<void> {
  if (argv[0] !== 'found-by') throw new Usage(`bugs takes: found-by [--since 2026-12-01] [--json]${argv[0] ? ` (not "${argv[0].slice(0, 30)}")` : ''}`);
  const { values, positionals } = opts(argv.slice(1), { since: { type: 'string' }, json: { type: 'boolean' } });
  if (positionals.length > 0) throw new Usage(`bugs found-by takes no argument "${positionals[0]!.slice(0, 40)}"`);
  const since = sinceOf(values.since);
  const d = await T.read<{ bugsFoundBy: BugsFoundBy }>(
    `query($since: String, $project: String) { bugsFoundBy(since: $since, project: $project) { since total escapedTotal notAnswered counts { source severity kind count } escaped { id severity source area title } escapedBySeverity { severity count } } }`,
    { since: since ? since.slice(0, 10) : null, project: runsProject() },
  );
  if (values.json) process.stdout.write(j(d.bugsFoundBy));
  else say(bugsText(d.bugsFoundBy));
}

async function cmdTests(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (sub === 'report') {
    const { values, positionals } = opts(argv.slice(1), { since: { type: 'string' }, json: { type: 'boolean' } });
    if (positionals.length > 0) throw new Usage(`tests report takes no argument "${positionals[0]!.slice(0, 40)}"`);
    const since = sinceOf(values.since);
    const d = await T.read<{ testSystemReport: { json: string } }>(`query($since: String) { testSystemReport(since: $since) { json } }`, { since: since ?? null }, LONG_WAIT_MS);
    const report = JSON.parse(d.testSystemReport.json) as Report;
    if (values.json) process.stdout.write(j(report));
    else say(reportText(report));
    return;
  }
  if (sub === 'archive-raw') {
    const { values, positionals } = opts(argv.slice(1), { missing: { type: 'boolean' } });
    if (positionals.length > 0 || values.missing !== true) throw new Usage('tests archive-raw --missing   (adds the raw report to archived runs that have none, when the run is still in the inbox; it only adds)');
    const r = await T.write({ command: 'tests archive-raw --missing', mutation: 'importRuns', variables: { rawMissing: true }, by: null }, LONG_WAIT_MS);
    if (!r.queued) say(r.done.message ?? 'raw reports added');
    return;
  }
  if (sub === 'import') {
    const { values, positionals } = opts(argv.slice(1), { rebuild: { type: 'boolean' }, 'owner-word': { type: 'string' }, 'accept-loss': { type: 'string' } });
    if (positionals.length > 0) throw new Usage(`tests import takes no argument "${positionals[0]!.slice(0, 40)}"`);
    if ((values['owner-word'] !== undefined || values['accept-loss'] !== undefined) && values.rebuild !== true) throw new Usage('--owner-word and --accept-loss only go with --rebuild');
    if (values.rebuild === true) {
      // a wipe is never kept for later (not in the outbox) and needs the owner's word: the orchestrator quotes it
      if (!values['owner-word']) throw new Usage('--rebuild wipes the run observations and reads data/runs again: it needs --owner-word "<what the owner said>"; the archive is checked first and nothing changes when it is incomplete');
      const done = await T.callNow('importRuns', { rebuild: true, note: values['owner-word'], ...(values['accept-loss'] ? { acceptLoss: values['accept-loss'].split(',').map((x) => x.trim()).filter(Boolean) } : {}) }, OWNER_BY_COMMENT, LONG_WAIT_MS);
      say(done.message ?? 'run rebuild done');
      return;
    }
    const r = await T.write({ command: 'tests import', mutation: 'importRuns', variables: { rebuild: false }, by: null }, LONG_WAIT_MS);
    if (!r.queued) say(r.done.message ?? 'run import done');
    return;
  }
  throw new Usage(`tests takes: report [--since] [--json] | import [--rebuild] | archive-raw --missing${sub ? ` (not "${sub.slice(0, 30)}"; the other test reads come in S2 and S3)` : ''}`);
}

/** `dragsilk work <slug> --remove-stub`: remove a work item a commit made (a stub) that nobody has linked or changed; the slug is not made again. */
async function cmdWork(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { 'remove-stub': { type: 'boolean' } });
  const slug = need(positionals[0], 'work slug');
  if (values['remove-stub'] !== true) throw new Usage('dragsilk work <slug> --remove-stub');
  const r = await T.write({ command: `work ${slug} --remove-stub`, mutation: 'removeStub', variables: { id: slug }, by: 'orchestrator' });
  if (!r.queued) say(r.done.change ? r.done.change.summary : (r.done.message ?? `${slug}: unchanged`));
}

async function cmdVerify(): Promise<void> {
  const d = await T.read<{ items: { id: string }[]; works: { id: string }[]; decisions: { id: string }[]; evidences: { id: string; file: string }[] }>(
    `{ items { id } works { id } decisions { id } evidences { id file } }`,
  );
  const problems: string[] = [];
  for (const e of d.evidences) if (!existsSync(join(EVIDENCE_DIR(), e.file))) problems.push(`evidence ${e.id}: file "${e.file}" is missing from ${EVIDENCE_DIR()}`);
  if (problems.length > 0) {
    process.stderr.write(`${problems.length} problem${problems.length === 1 ? '' : 's'}:\n${problems.map((p) => `  ${p}`).join('\n')}\n`);
    process.exitCode = 1;
    return;
  }
  say(`ok: ${d.items.length} items, ${d.works.length} work, ${d.decisions.length} decisions, ${d.evidences.length} evidence files present`);
}

/** The commands that work on files and on the database directly say their trouble in plain words: no stack. */
async function plain<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof TrackError || e instanceof Usage) throw e;
    throw new TrackError(e instanceof Error ? e.message : String(e));
  }
}

async function cmdImportSeed(argv: string[]): Promise<void> {
  const { positionals } = opts(argv, {});
  const path = resolve(positionals[0] ?? join(env.homeDir, 'seed', 'seed.json'));
  const c = await (await needPrivate('import-seed')).importSeed(T, path);
  say(`imported into the graph: ${c.items} items, ${c.work} work, ${c.decisions} decisions, ${c.releases} releases; ${c.skipped} already there`);
}

async function cmdSnapshot(): Promise<void> {
  const { makeSnapshot } = await import('../src/ops/snapshot.ts');
  const r = await makeSnapshot((q, v) => T.read(q, v ?? {}, LONG_WAIT_MS), { repoRoot, dataDir: env.dataDir });
  say(`snapshot written: ${r.path}`);
  say(`${Math.round(r.bytes / 1024)} KB, ${r.records} records, ${r.pictures_inlined} pictures inlined, ${r.listed_by_name} files listed by name only`);
}

// ---- round 4: code ----

interface CodeCommitT {
  sha: string;
  at: string | null;
  subject: string;
  work: string | null;
  row: string;
}
interface CodeLinkT {
  fileCommits?: { sha: string }[];
  repo: string;
  path: string;
  nowAt: string | null;
  package: string | null;
  confidence: string;
  source: string;
  lines: string | null;
  symbol: string | null;
  observedAt: string | null;
  state: string;
  fixChangedIt: boolean;
  commits: CodeCommitT[];
}

const STATE_WORDS: Record<string, string> = {
  current: 'no change',
  'lines-changed': 'these lines changed',
  'changed-elsewhere': 'the file changed elsewhere',
  'lines-removed': 'these lines were removed',
  deleted: 'deleted',
  moved: 'moved',
  unchecked: 'not checked',
};

/** `dragsilk code <BUG-id|I-n|P-n|work-slug> [--json]`: the files, packages and (for a bug) what changed since it was logged. Never changes anything. */
interface HandMergeT {
  repo: string;
  sha: string;
  subject: string | null;
  mergedInto: string[];
  work: string;
  by: string;
  at: string | null;
  reason: string;
}

/** The merges linked to a work item by hand, one line each, marked as such (`dragsilk code`, `dragsilk show`). */
function handMergeLines(merges: HandMergeT[]): string[] {
  if (merges.length === 0) return [];
  return [
    `Merges linked by hand (${merges.length}; they carry no Work: line):`,
    ...merges.map((m) => `  ${m.sha.slice(0, 8)} [linked by hand] ${m.subject ?? '(commit not in the cache yet)'}${m.mergedInto.length ? ` (into ${m.mergedInto.join(', ')})` : ''}: ${m.by}, ${(m.at ?? '').slice(0, 10)}: ${m.reason}`),
  ];
}

async function cmdCode(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { json: { type: 'boolean' } });
  const id = need(positionals[0], 'a bug id, an item or initiative id, or a work slug');
  if (positionals.length > 1) throw new Usage('code takes one id');
  if (BUG_RE.test(id)) {
    const d = await T.read<{ bugCode: { id: string; checking: boolean; note: string | null; comparison: { repo: string; name: string; tip: string | null } | null; firstSeenHead: string | null; bulkImport: boolean; linesChanged: number; changedElsewhere: number; links: CodeLinkT[]; alsoNamed: string[]; fixOnBranch: string | null } }>(
      `query($id: ID!) { bugCode(id: $id) { id checking note comparison { repo name tip } firstSeenHead bulkImport linesChanged changedElsewhere alsoNamed fixOnBranch
        links { repo path nowAt package confidence source lines symbol observedAt state fixChangedIt fileCommits { sha } commits { sha at subject work row } } } }`,
      { id },
    );
    const b = d.bugCode;
    if (values.json) return void process.stdout.write(j(b));
    say(`${b.id}${b.comparison ? ` compared with ${b.comparison.name}${b.comparison.tip ? ` at ${b.comparison.tip.slice(0, 7)}` : ''}` : ''}${b.checking ? ' (still checking)' : ''}`);
    if (b.links.length === 0) say(b.note ?? 'no code links');
    for (const l of b.links) {
      say(`${l.confidence} ${l.path}${l.lines ? `:${l.lines}` : ''}${l.symbol ? `::${l.symbol}` : ''}${l.package ? ` (${l.package})` : ''} [${l.source}] ${STATE_WORDS[l.state] ?? l.state}${l.nowAt ? ` -> ${l.nowAt}` : ''}${l.fixChangedIt ? ' (the fix changed this file)' : ''}`);
      if (l.fileCommits?.length) say(`    the file changed elsewhere: ${l.fileCommits.length} commits`);
      for (const c of l.commits) say(`    ${c.sha.slice(0, 7)} ${(c.at ?? '').slice(0, 10)} ${c.row === 'the-fix' ? '[the fix] ' : ''}${c.subject}${c.work ? ` (${c.work})` : ''}`);
    }
    if (b.alsoNamed.length) say(`also named: ${b.alsoNamed.join(', ')}`);
    if (b.fixOnBranch) say(b.fixOnBranch);
    return;
  }
  const d = await T.read<{ recordCode: { id: string; kind: string; fromBranch: boolean; note: string | null; files: number; commits: number; packages: { name: string | null; folder: string | null; files: number; commits: number }[]; expectedArea: { name: string; folder: boolean }[]; outsideExpected: string[]; merges: HandMergeT[] } }>(
    `query($id: ID!) { recordCode(id: $id) { id kind fromBranch note files commits packages { name folder files commits } expectedArea { name folder } outsideExpected merges { repo sha subject mergedInto work by at reason } } }`,
    { id },
  ).catch((e: unknown) => {
    if (e instanceof TrackError && /is not an initiative, item, bug or work id/.test(e.message)) throw new Usage(e.message);
    throw e;
  });
  const r = d.recordCode;
  if (values.json) return void process.stdout.write(j(r));
  say(`${r.id} (${r.kind}): ${r.files} files in ${r.commits} commits${r.fromBranch ? ' (from the branch, before the commit rule)' : ''}${r.note && r.files === 0 ? `; ${r.note}` : ''}`);
  for (const p of r.packages) say(`  ${p.name ?? 'not in a package'}: ${p.files} files, ${p.commits} commits`);
  for (const l of handMergeLines(r.merges)) say(l);
  if (r.expectedArea.length) say(`meant to touch: ${r.expectedArea.map((a) => a.name).join(', ')}${r.outsideExpected.length ? `; outside it: ${r.outsideExpected.join(', ')}` : ''}`);
}

/** `dragsilk comment <id> "<text>" [--also <id>]...`: a comment on a record (work, item, bug, decision, initiative, release). */
async function cmdComment(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { also: { type: 'string', multiple: true } });
  const id = need(positionals[0], 'a record id');
  const text = need(positionals[1], 'the comment text (in quotes)');
  if (positionals.length > 2) throw new Usage('comment takes an id and the text in quotes');
  const also = values.also ?? [];
  const r = await T.write({ command: `comment ${id}`, mutation: 'comment', variables: { id, text, ...(also.length ? { also } : {}) }, by: null, ...(shapeOf(id) === 'work' ? { byFromWork: id } : {}) });
  if (!r.queued) say(`${r.done.id} on ${id}`);
}

/** `dragsilk also <CM-id> <record id> [--remove]`: a comment is also about another record. */
async function cmdAlso(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { remove: { type: 'boolean' } });
  const id = need(positionals[0], 'a comment id (CM-…)');
  const target = need(positionals[1], 'a record id');
  if (positionals.length > 2) throw new Usage('also takes a comment id and a record id');
  const remove = values.remove === true;
  const r = await T.write({ command: `also ${id} ${target}${remove ? ' --remove' : ''}`, mutation: remove ? 'commentAlsoRemove' : 'commentAlso', variables: { id, target }, by: null });
  if (!r.queued) say(r.done.message ?? `${id}: ${remove ? 'no longer' : 'now'} also about ${target}`);
}

/** `dragsilk area <I-id> <package|folder/> [--remove]`: where an item is expected to touch code (an intention). */
async function cmdArea(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { remove: { type: 'boolean' } });
  const id = need(positionals[0], 'an item id (I-…)');
  const area = need(positionals[1], 'a package name or a folder path ending in /');
  if (positionals.length > 2) throw new Usage('area takes an item id and one package or folder');
  const remove = values.remove === true;
  const r = await T.write({ command: `area ${id} ${area}${remove ? ' --remove' : ''}`, mutation: remove ? 'removeExpectedArea' : 'setExpectedArea', variables: { id, area }, by: null });
  if (!r.queued) say(r.done.message ?? `${id}: expected area ${remove ? 'removed' : 'set'} ${area}`);
}

/** `dragsilk recheck <BUG> <path> [--repo name]`: "I re-checked this file": the comparison starts at the comparison tip now. */
async function cmdRecheck(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { repo: { type: 'string' }, lines: { type: 'string' }, symbol: { type: 'string' } });
  const bug = need(positionals[0], 'a bug id');
  const path = need(positionals[1], 'a repo-relative path');
  if (positionals.length > 2) throw new Usage('recheck takes a bug and a path');
  if (values.lines !== undefined && values.symbol !== undefined) throw new Usage('give --lines or --symbol, not both');
  if (!BUG_RE.test(bug)) throw new TrackError(`"${bug}" is not a bug id (BUG-YYYYMMDD-words)`);
  const why = pathProblem(path);
  if (why !== null) throw new TrackError(`path "${path.slice(0, 80)}" ${why}`);
  const r = await T.write({ command: `recheck ${bug} ${path}`, mutation: 'recheckBugFile', variables: { id: bug, path, ...(values.repo ? { repo: values.repo } : {}), ...(values.lines !== undefined ? { lines: values.lines.includes('-') ? values.lines : `${values.lines}-${values.lines}` } : {}), ...(values.symbol !== undefined ? { symbol: values.symbol } : {}) }, by: null });
  if (!r.queued) say(`${bug}: ${path} re-checked`);
}

/** `dragsilk list comments [--about <id>] [--json]` (called from cmdList). */
async function listComments(about: string | undefined, json: boolean): Promise<void> {
  const d = await T.read<{ commentList: { id: string; text: string; at: string; by: string; origin: string; originKind: string; also: { id: string; source: string }[] }[] }>(
    `query($about: ID) { commentList(limit: 100, about: $about) { id text at by origin originKind also { id source } } }`,
    { about: about ?? null },
  );
  if (json) return void process.stdout.write(j(d.commentList));
  for (const c of d.commentList) say(`${c.id} ${c.at.slice(0, 16)} ${c.by} on ${c.origin}${c.also.length ? ` (also: ${c.also.map((a) => a.id).join(', ')})` : ''}: ${c.text.replace(/\s+/g, ' ').slice(0, 120)}`);
  say(`${d.commentList.length} comments`);
}

/** `dragsilk bug-file <BUG> <path> ...`: a link between a bug and a file, written by a person or an agent (a judgement). */
async function cmdBugFile(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { repo: { type: 'string' }, lines: { type: 'string' }, symbol: { type: 'string' }, at: { type: 'string' }, confirmed: { type: 'boolean' }, remove: { type: 'boolean' } });
  const bug = need(positionals[0], 'a bug id');
  const path = need(positionals[1], 'a repo-relative path');
  if (positionals.length > 2) throw new Usage(`bug-file takes a bug and a path, not "${positionals[2]!.slice(0, 40)}"`);
  if (!BUG_RE.test(bug)) throw new TrackError(`"${bug}" is not a bug id (BUG-YYYYMMDD-words)`);
  const why = pathProblem(path);
  if (why !== null) throw new TrackError(`path "${path.slice(0, 80)}" ${why}: give a path relative to the repository, with /`);
  if (values.lines !== undefined && values.symbol !== undefined) throw new Usage('give --lines or --symbol, not both');
  if (values.lines !== undefined && !/^\d{1,7}(-\d{1,7})?$/.test(values.lines)) throw new Usage('--lines must look like 120-140 (or 120)');
  if (values.lines !== undefined) {
    const [a, b] = values.lines.split('-').map(Number);
    if ((a ?? 0) < 1 || (b ?? a ?? 0) < (a ?? 0)) throw new Usage('--lines: the first line is at least 1 and not after the last');
  }
  if (values.symbol !== undefined && !/^[A-Za-z_$][\w$.]{0,119}$/.test(values.symbol)) throw new Usage('--symbol must be a function name');
  if (values.at !== undefined && !SHA_RE.test(values.at)) throw new Usage('--at must be a commit id (7 to 40 lower case hex digits)');
  if (values.repo !== undefined && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(values.repo)) throw new Usage('--repo must be a repository name (my-app)');
  if (values.remove && (values.confirmed || values.at !== undefined)) throw new Usage('--remove takes the bug and the path, and --lines or --symbol to name one link');
  const repo = values.repo; // absent: the server uses the first repository of the settings
  if (values.remove) {
    const r = await T.write({ command: `bug-file ${bug} ${path} --remove`, mutation: 'unlinkBugFile', variables: { id: bug, ...(repo !== undefined ? { repo } : {}), path, ...(values.lines !== undefined ? { lines: values.lines.includes('-') ? values.lines : `${values.lines}-${values.lines}` } : {}), ...(values.symbol !== undefined ? { symbol: values.symbol } : {}) }, by: null });
    if (!r.queued) say(`${bug}: link to ${path} removed`);
    return;
  }
  const r = await T.write({
    command: `bug-file ${bug} ${path}`,
    mutation: 'linkBugFile',
    variables: { id: bug, ...(repo !== undefined ? { repo } : {}), path, ...(values.lines !== undefined ? { lines: values.lines.includes('-') ? values.lines : `${values.lines}-${values.lines}` } : {}), ...(values.symbol !== undefined ? { symbol: values.symbol } : {}), ...(values.at !== undefined ? { at: values.at } : {}), ...(values.confirmed ? { confirmed: true } : {}) },
    by: null,
  });
  if (!r.queued) say(`${bug}: linked to ${path}${values.confirmed ? ' (confirmed)' : ''}`);
}

/** `dragsilk link-merge <commit> <work-slug> --reason "..."` or `dragsilk link-merge <commit> --none --reason "..."`: a merge with no Work: line (a judgement). */
async function cmdLinkMerge(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { reason: { type: 'string' }, none: { type: 'boolean' }, repo: { type: 'string' } });
  const commit = need(positionals[0], 'a merge commit id (7 to 40 hex digits; dragsilk doctor prints the first 8)');
  const work = positionals[1];
  if (positionals.length > 2) throw new Usage(`link-merge takes a commit and a work slug, not "${positionals[2]!.slice(0, 40)}"`);
  if (!SHA_RE.test(commit)) throw new Usage('the commit must be a commit id (7 to 40 lower case hex digits)');
  if (values.none && work !== undefined) throw new Usage('give a work slug or --none, not both');
  if (!values.none && work === undefined) throw new Usage('link-merge takes a commit and the work slug it belongs to (or --none: the merge has no work item, on purpose)');
  if (work !== undefined && !/^[a-z0-9][a-z0-9-]{0,99}$/.test(work)) throw new Usage(`"${work.slice(0, 40)}" is not a work slug (lowercase letters, digits and dashes)`);
  if (values.reason === undefined || values.reason.trim() === '') throw new Usage('--reason "..." is required: say why the merge belongs to that work item (or has none)');
  if (values.repo !== undefined && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(values.repo)) throw new Usage('--repo must be a repository name (my-app)');
  const r = await T.write({
    command: `link-merge ${commit}${work ? ` ${work}` : ' --none'}`,
    mutation: 'linkMerge',
    variables: { commit, ...(values.repo ? { repo: values.repo } : {}), ...(work ? { work } : { none: true }), reason: values.reason.trim() },
    by: null,
    ...(work ? { byFromWork: work } : {}),
  });
  if (!r.queued) say(work ? `merge ${commit.slice(0, 8)} linked to ${work}` : `merge ${commit.slice(0, 8)} marked as having no work item, on purpose`);
}

/** `dragsilk stop-link <from> <to> --reason "..." [--at <day|time>]` (I-118): the link stopped being true; it is closed, not deleted. */
async function cmdStopLink(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { reason: { type: 'string' }, at: { type: 'string' } });
  const from = need(positionals[0], 'the record the link starts from (a work slug, an I- id or a W id)');
  const to = need(positionals[1], 'the record the link goes to (an I- id, a BUG- id or a work slug)');
  if (positionals.length > 2) throw new Usage(`stop-link takes two ids, not "${positionals[2]!.slice(0, 40)}"`);
  if (values.reason === undefined || values.reason.trim() === '') throw new Usage('--reason "..." is required: say why the link is no longer true');
  const r = await T.write({
    command: `stop-link ${from} ${to}`,
    mutation: 'stopLink',
    variables: { from, to, reason: values.reason.trim(), ...(values.at !== undefined ? { at: values.at } : {}) },
    by: null,
    ...(shapeOf(from) === 'work' ? { byFromWork: from } : {}),
  });
  if (!r.queued) say(r.done.message ?? `${from} -> ${to}: stopped`);
}

/** The day of an ISO time in this machine's zone (the zone the server reads a day in). */
const localDay = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

interface ValidLinkOut {
  type: string;
  from: string;
  to: string;
  state: string;
  validFrom: string | null;
  validFromSource: string;
  learnedAt: string | null;
  stoppedAt: string | null;
  stopLearnedAt: string | null;
  stoppedBy: string | null;
  reason: string | null;
}

/** `dragsilk links [<id>] [--as-of <day|time>] [--stopped] [--json]` (I-118): the validity links true at the end of that day (now by default). */
async function cmdLinks(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { 'as-of': { type: 'string' }, stopped: { type: 'boolean' }, json: { type: 'boolean' } });
  if (positionals.length > 1) throw new Usage(`links takes at most one id, not "${positionals[1]!.slice(0, 40)}"`);
  const d = await T.read<{ validLinks: { asOf: string; of: string | null; links: ValidLinkOut[] } }>(
    `query($of: ID, $asOf: String, $stopped: Boolean) { validLinks(of: $of, asOf: $asOf, stopped: $stopped) { asOf of links { type from fromKind to toKind state validFrom validFromSource learnedAt stoppedAt stopLearnedAt stoppedBy reason } } }`,
    { of: positionals[0] ?? null, asOf: values['as-of'] ?? null, stopped: values.stopped === true },
  );
  const v = d.validLinks;
  if (values.json) {
    process.stdout.write(j(v));
    return;
  }
  const day = (s: string | null): string => (s === null ? 'always' : localDay(s));
  say(`links${v.of ? ` of ${v.of}` : ''} as of ${v.asOf}: ${v.links.length}`);
  for (const l of v.links) {
    const since = `true since ${day(l.validFrom)}${l.validFromSource === 'stored' ? '' : ` (${l.validFromSource})`}`;
    say(l.state === 'stopped' ? `  ${l.type.padEnd(6)} ${l.from} -> ${l.to}  STOPPED ${day(l.stoppedAt)} by ${l.stoppedBy ?? '?'}: ${l.reason ?? ''}` : `  ${l.type.padEnd(6)} ${l.from} -> ${l.to}  ${since}${l.stoppedAt ? `, stopped later (${day(l.stoppedAt)})` : ''}`);
  }
}

/** `dragsilk more-owed <slug> --reason "..."` or `--clear`: all of its commits are merged, and more is still owed on this work (a judgement). */
async function cmdMoreOwed(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { reason: { type: 'string' }, clear: { type: 'boolean' } });
  const slug = need(positionals[0], 'a work slug');
  if (positionals.length > 1) throw new Usage(`more-owed takes one work slug, not "${positionals[1]!.slice(0, 40)}"`);
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug)) throw new Usage(`"${slug.slice(0, 40)}" is not a work slug (lowercase letters, digits and dashes)`);
  if (values.clear && values.reason !== undefined) throw new Usage('give --reason or --clear, not both');
  if (!values.clear && (values.reason === undefined || values.reason.trim() === '')) throw new Usage('--reason "..." is required: say what is still owed on this work (or --clear)');
  const r = await T.write({
    command: `more-owed ${slug}${values.clear ? ' --clear' : ''}`,
    mutation: 'setWorkOwed',
    variables: { id: slug, ...(values.clear ? { clear: true } : { reason: values.reason!.trim() }) },
    by: null,
    byFromWork: slug,
  });
  if (!r.queued) say(r.done.message ?? (values.clear ? `${slug}: the "more is owed" note is gone` : `${slug}: more is owed (it lapses when a new commit names the work)`));
}

// ---- the tracker's files and the graph ----

interface SyncArgs {
  quiet: boolean;
  repo: string | undefined;
  since: string | undefined;
}

/** Parse the command line of `dragsilk sync`. Throws Usage. */
function syncArgs(argv: string[]): SyncArgs {
  const { values, positionals } = opts(argv, { quiet: { type: 'boolean' }, repo: { type: 'string' }, since: { type: 'string' } });
  if (positionals.length > 0) throw new Usage(`sync takes no argument "${positionals[0]!.slice(0, 40)}"`);
  if (values.since !== undefined && !SHA_RE.test(values.since)) throw new Usage('--since must be a commit id (7 to 40 lower case hex digits)');
  if (values.repo !== undefined && (values.repo === '' || values.repo.includes('\0'))) throw new Usage('--repo must be a folder of a repository');
  return { quiet: values.quiet === true, repo: values.repo, since: values.since };
}

/** The real path of --repo: the tracker server matches it against its own worktree list; the CLI runs no git. */
function realRepo(repo: string | undefined): string | undefined {
  if (repo === undefined) return undefined;
  try {
    return realpathSync(resolve(repo));
  } catch {
    throw new TrackError(`--repo ${repo.slice(0, 200)} is not a folder`);
  }
}

const QUIET_MS = 2000;

/** `dragsilk sync --quiet`: no outbox, nothing queued, two seconds for everything, "requested" at once; the next sync catches up. */
async function syncQuiet(a: SyncArgs, port: number): Promise<void> {
  const t0 = Date.now();
  const skip = (why: string): void => void process.stderr.write(`dragsilk: sync skipped (${why}); the next sync catches up\n`);
  try {
    const repo = realRepo(a.repo);
    const found = await findServer(env.url, { homeId: homeIdOf(env.homeDir), firstPort: port, probeMs: 1000 });
    const base = found.base;
    if (!base) return skip(found.reason ?? 'the tracker is not reachable');
    const left = Math.max(250, QUIET_MS - (Date.now() - t0));
    const out = await sendMutation(base, 'syncNow', { quiet: true, ...(repo !== undefined ? { path: repo } : {}), ...(a.since !== undefined ? { since: a.since } : {}) }, { by: 'bug sync', clientKey: newClientKey() }, left, homeIdOf(env.homeDir));
    if (out.kind === 'ok') say(out.done.message ?? 'requested');
    else skip(out.kind === 'unreachable' ? out.why : out.message);
  } catch (e) {
    skip(e instanceof Error ? e.message : String(e));
  }
}

async function cmdSync(argv: string[]): Promise<void> {
  const a = syncArgs(argv);
  const repo = realRepo(a.repo);
  const done = await T.callNow('syncNow', { ...(repo !== undefined ? { path: repo } : {}), ...(a.since !== undefined ? { since: a.since } : {}) }, 'bug sync', LONG_WAIT_MS);
  say(done.message ?? 'sync finished');
}

/** `dragsilk exists <work-slug|BUG-id> [--json]`: 0 known, 3 not known, 4 unreachable, 64 not an id (contract P10, P12). */
async function cmdExists(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { json: { type: 'boolean' } });
  const id = need(positionals[0], 'a work slug or a BUG- id');
  if (positionals.length > 1) throw new Usage('exists takes one id');
  const kind = idKind(id);
  if (kind === null) throw new Usage(`"${id.slice(0, 60)}" is neither a work slug (a-z, 0-9, dashes) nor a bug id (BUG-YYYYMMDD-words)`);
  const d = await T.read<{ works: { id: string; archived: boolean | null }[]; bugs: { id: string; gone: boolean | null }[] }>(
    `query($id: ID!) { works(where: { id: { eq: $id } }) { id archived } bugs(where: { id: { eq: $id } }) { id gone } }`,
    { id },
  );
  const w = kind === 'work' ? d.works[0] : undefined;
  const b = kind === 'bug' ? d.bugs[0] : undefined;
  const known = w !== undefined || b !== undefined;
  // a bug whose file left every checkout, and an archived work item, are still known: the tracker holds their record
  if (values.json) process.stdout.write(j({ id, kind, known, ...(w ? { archived: w.archived === true } : {}), ...(b ? { gone: b.gone === true } : {}) }));
  else say(known ? `${id}: known (${kind}${w?.archived ? ', archived' : ''}${b?.gone ? ', its file is gone from every checkout' : ''})` : `${id}: not known to the tracker`);
  if (!known) process.exitCode = 3;
}

/** `dragsilk doctor [--json]`: 0 nothing listed, 5 something listed, 4 unreachable (contract P10). */
async function cmdDoctor(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { json: { type: 'boolean' } });
  if (positionals.length > 0) throw new Usage(`doctor takes no argument "${positionals[0]!.slice(0, 40)}"`);
  const d = await T.read<{ doctor: { exitCode: number; total: number; ruleStart: string | null; beforeRuleCommits: number; beforeRuleSample: { id: string | null; text: string }[]; lists: { key: string; title: string; information: boolean; beforeRule: boolean; why: string; count: number; lines: { id: string | null; text: string; command: string | null; createWork: { id: string; title: string; release: string } | null }[] }[] } }>(
    `{ doctor { exitCode total ruleStart beforeRuleCommits beforeRuleSample { id text } lists { key title information beforeRule why count lines { id text command createWork { id title release summary } } } } }`,
    {},
    LONG_WAIT_MS,
  );
  const x = d.doctor;
  if (values.json) process.stdout.write(j(x));
  else {
    for (const l of x.lists) {
      const head = l.beforeRule && l.count === 0 ? `${l.title}: before the commit rule starts in this repository` : l.count === 0 ? `${l.title}: none` : `${l.title}${l.information ? ' (for information)' : ''}: ${l.count}`;
      say(head);
      for (const line of l.lines) say(`  ${line.text}${line.command ? `\n    clear it with: ${line.command}` : ''}`);
    }
    say(`before the rule: ${x.beforeRuleCommits} commits${x.beforeRuleCommits > 0 ? ' (commits the rule does not cover; not violations)' : ''}`);
    say(x.exitCode === 0 ? 'doctor: nothing to act on' : `doctor: ${x.total} to act on`);
  }
  if (x.exitCode !== 0) process.exitCode = 5;
}

async function cmdOutbox(argv: string[]): Promise<void> {
  const { values } = opts(argv, { replay: { type: 'boolean' }, resend: { type: 'boolean' } });
  if (values.resend) {
    // R5-1: the calls a replay set aside only because they were saved in a folder this data home provably was (pnpm db:adopt --moved-from)
    const { formerIdsOf, readOwnDbRecord } = await import('../src/db/record.ts');
    const former = formerIdsOf(readOwnDbRecord(env.homeDir));
    const r = await T.outbox.resend(former.ids, homeIdOf(env.homeDir));
    say(r.resent.length === 0 ? 'queued again 0 calls (none set aside belongs to a data folder this one was)' : `queued again ${r.resent.length} call${r.resent.length === 1 ? '' : 's'} for this data home (saved in ${former.paths.join(', ')}, which this data folder was): the server sends ${r.resent.length === 1 ? 'it' : 'them'} when it runs, or now: dragsilk outbox --replay`);
    for (const l of r.resent) say(`  queued again: ${l.command} (${l.clientKey})`);
    for (const k of r.kept) say(`  still set aside: ${k.line.command} (${k.line.clientKey}): ${k.why}`);
    return;
  }
  if (values.replay) {
    const base = await T.server();
    if (!base) throw new TrackError(`the tracker is not reachable (${T.reason}). Start it with: pnpm start (in the code folder ${repoRoot})`);
    const r = await T.replayNow();
    if (r) say(`sent ${r.sent}, set aside ${r.refused.length}, still waiting ${r.left}`);
    return;
  }
  const waiting = T.outbox.pending();
  const refused = T.outbox.refusedLines();
  if (waiting.length === 0) say('(nothing waiting in the outbox)');
  for (const [i, l] of waiting.entries()) say(`${i + 1}  ${l.at}  ${l.command}  by ${l.by ?? `(the agent of ${l.byFromWork ?? '?'})`}`);
  if (refused.length > 0) {
    say(`set aside as refused (${refused.length}, outbox/refused.jsonl):`);
    for (const l of refused) say(`  ${l.refusedAt}  ${l.command}: ${l.reason}`);
    if (refused.some((l) => l.code === 'OTHER_HOME')) say('calls saved in another data folder: if this data folder was moved or renamed from it (pnpm db:adopt --moved-from), dragsilk outbox --resend queues them again; nothing is ever dropped from refused.jsonl by itself');
  }
}

/** `dragsilk export [--allow-shrink]`: the flag confirms a fall of the records of more than export_shrink_max_percent since the last export (R3-5). */
async function cmdExport(argv: string[]): Promise<void> {
  const { values } = opts(argv, { 'allow-shrink': { type: 'boolean' } });
  const { connectFromEnv } = await import('../src/ops/connect.ts');
  const { exportGraph } = await import('../src/ops/export.ts');
  const c = await connectFromEnv(env);
  try {
    const r = await exportGraph(c.driver, join(env.homeDir, 'export', 'graph.jsonl'), { homeDir: env.homeDir, allowShrink: values['allow-shrink'] === true, ...(T.config.export_shrink_max_percent !== undefined ? { maxShrinkPercent: T.config.export_shrink_max_percent } : {}) });
    say(`exported ${r.nodes} nodes and ${r.edges} edges to ${r.path} (${r.bytes} bytes${r.changed ? '' : ', the same as before'})`);
  } finally {
    await c.close();
  }
}

/** `dragsilk backup [--require-copy]`: with the flag, a backup that copied nothing (the drive is not connected) exits 3 instead of 0 (M4: a step that must have a copy checks the exit code). */
async function cmdBackup(argv: string[]): Promise<void> {
  const { values } = opts(argv, { 'require-copy': { type: 'boolean' }, claim: { type: 'boolean' } });
  const { connectFromEnv } = await import('../src/ops/connect.ts');
  const { runBackup } = await import('../src/ops/backup.ts');
  const c = await connectFromEnv(env).catch(() => null);
  try {
    const r = await runBackup({ config: T.config, dataDir: env.dataDir, homeDir: env.homeDir, driver: c?.driver ?? null, claim: values.claim === true });
    say(r.text);
    if (!r.mounted && values['require-copy'] === true) {
      process.stderr.write('dragsilk: no backup was made (the drive is not connected); --require-copy makes that an error\n');
      process.exitCode = 3;
    }
  } finally {
    await c?.close();
  }
}

async function cmdRestoreGraph(argv: string[]): Promise<void> {
  const { restoreGraph } = await import('../src/ops/restore.ts');
  const { values, positionals } = opts(argv, { into: { type: 'string' }, 'password-file': { type: 'string' }, 'yes-this-database': { type: 'boolean' }, 'live-database': { type: 'boolean' } });
  const file = need(positionals[0], 'export file');
  const into = need(values.into, '--into <bolt url>');
  const r = await restoreGraph({ file: resolve(file), boltUrl: into, passwordFile: values['password-file'] ? resolve(values['password-file']) : env.authFile, livePort: Number(/:(\d+)$/.exec(LIVE_NEO4J_URI)?.[1] ?? 7690), confirmed: values['yes-this-database'] === true, liveOk: values['live-database'] === true, log: say });
  say(`restored ${r.nodes} nodes and ${r.edges} edges into ${into}`);
  for (const [k, n] of Object.entries(r.byLabel)) say(`  ${k}: ${n}`);
}

async function cmdMigrate(argv: string[]): Promise<void> {
  const { values } = opts(argv, { from: { type: 'string' }, 'keep-legacy': { type: 'boolean' } });
  const from = resolve(values.from ?? env.dataDir);
  const m = await needPrivate('migrate');
  if (values['keep-legacy']) {
    say(m.keepLegacy(from, env.homeDir, say));
    return;
  }
  const ok = await m.migrate({ tracker: T, from, say });
  if (!ok) process.exitCode = 1;
}

async function cmdMigrateRound3(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { 'dry-run': { type: 'boolean' }, 'live-tracker-yes': { type: 'boolean' } });
  const m = (await needPrivate('migrate-round3')).round3;
  const step = need(positionals[0], `a step (${m.steps.join(', ')})`);
  if (!m.steps.includes(step)) throw new Usage(`unknown step "${step}" (${m.steps.join(', ')})`);
  const code = await m.run({
    env,
    config: T.config,
    step,
    ...(positionals[1] !== undefined ? { file: resolve(positionals[1]) } : {}),
    dryRun: values['dry-run'] === true,
    liveTrackerYes: values['live-tracker-yes'] === true,
    outboxCount: T.outbox.count(),
    say,
  });
  if (code !== 0) process.exitCode = code;
}

/** The command that is running, for the exit codes of the three that have their own (contract P10). */
let running = '';
const OWN_EXIT = new Set(['sync', 'exists', 'doctor']);

async function cmdMigrateRound4(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { 'dry-run': { type: 'boolean' }, 'live-tracker-yes': { type: 'boolean' } });
  const m = (await needPrivate('migrate-round4')).round4;
  const step = need(positionals[0], `a step (${m.steps.join(', ')})`);
  if (!m.steps.includes(step)) throw new Usage(`unknown step "${step}" (${m.steps.join(', ')})`);
  if (positionals.length > 1) throw new Usage(`migrate-round4 takes one step, not "${positionals[1]!.slice(0, 40)}"`);
  const code = await m.run({
    env,
    config: T.config,
    step,
    dryRun: values['dry-run'] === true,
    liveTrackerYes: values['live-tracker-yes'] === true,
    outboxCount: T.outbox.count(),
    say,
  });
  if (code !== 0) process.exitCode = code;
}

async function cmdMigrateRound5(argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv, { 'dry-run': { type: 'boolean' }, 'live-tracker-yes': { type: 'boolean' }, out: { type: 'string' }, file: { type: 'string' } });
  const m = (await needPrivate('migrate-round5')).round5;
  const step = need(positionals[0], `a step (${m.steps.join(', ')})`);
  if (!m.steps.includes(step)) throw new Usage(`unknown step "${step}" (${m.steps.join(', ')})`);
  if (positionals.length > 1) throw new Usage(`migrate-round5 takes one step, not "${positionals[1]!.slice(0, 40)}"`);
  const code = await m.run({
    env,
    config: T.config,
    step,
    dryRun: values['dry-run'] === true,
    liveTrackerYes: values['live-tracker-yes'] === true,
    outboxCount: T.outbox.count(),
    ...(values['out'] !== undefined ? { out: resolve(values['out']) } : {}),
    ...(values['file'] !== undefined ? { file: resolve(values['file']) } : {}),
    say,
  });
  if (code !== 0) process.exitCode = code;
}

async function main(): Promise<void> {
  const [cmd, ...rest0] = process.argv.slice(2);
  const rest = cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h' ? rest0 : takeProjectFlag(rest0);
  if (cmd === undefined || cmd === '--help' || cmd === '-h' || (cmd === 'help' && rest0.length === 0)) return say(USAGE);
  // `dragsilk help <command>` and `dragsilk <command> --help`: the lines of that command, exit 0
  const wanted = cmd === 'help' ? rest0[0] : rest0[0] === '--help' || rest0[0] === '-h' ? cmd : undefined;
  if (wanted !== undefined) {
    const lines = helpOf(USAGE, wanted);
    if (lines === null) throw new Usage(`no command named "${wanted.slice(0, 40)}"`);
    return say(lines);
  }
  if (OWNER_ONLY.has(cmd) && !hasPrivate()) throw new TrackError(notInThisBuild(cmd));
  running = cmd;
  // the command line of `sync` is checked first: a wrong one is 64 even under --quiet, anything else under --quiet is exit 0
  if (cmd === 'sync') syncArgs(rest);
  let config;
  try {
    const inst = loadInstallation(env);
    config = inst.config;
    assertNotWatched(env, config, inst.profilesDir);
  } catch (e) {
    if (cmd === 'sync' && QUIET_SYNC) {
      process.stderr.write(`dragsilk: sync skipped (${e instanceof Error ? e.message : String(e)}); the next sync catches up\n`);
      return;
    }
    // R3-6: no data home at all is one plain line, never a stack trace (the same words as the loader's line, src/profile/load.ts)
    if (!existsSync(env.configPath) && !env.configExplicit) throw new TrackError(`no installation was found at ${env.homeDir}: there is no settings file ${env.configPath}, so nothing was sent and nothing was saved. Set DRAGSILK_HOME to your data home, or make one with "pnpm bootstrap" in the tracker's folder ${repoRoot}.`);
    // a settings or profile problem is a plain line, whatever error type the loader threw (no stack trace for what a person can fix)
    throw e instanceof Usage || e instanceof TrackError || !(e instanceof Error) ? e : new TrackError(e.message);
  }
  T = new Tracker(env, config);
  if (cmd === 'sync' && QUIET_SYNC) return syncQuiet(syncArgs(rest), config.port ?? PORT_MIN);
  switch (cmd) {
    case 'claim': return cmdClaim(rest);
    case 'stage': return cmdStage(rest);
    case 'check': return cmdCheck(rest);
    case 'review': return cmdReview(rest);
    case 'note': return cmdNote(rest);
    case 'evidence': return cmdEvidence(rest);
    case 'option-picture': return cmdOptionPicture(rest);
    case 'bug': return cmdBug(rest);
    case 'ask': return cmdAsk(rest);
    case 'handback': return cmdHandback(rest);
    case 'depends': return cmdDepends(T, rest, { say, inProject });
    case 'ready': return cmdReady(T, rest, { say, inProject });
    case 'renew': return cmdRenew(rest);
    case 'show': return cmdShow(rest);
    case 'prime': return primeCommand((q, v) => T.read(q, v), rest, (t) => void process.stdout.write(t));
    case 'find': return findCommand((q, v) => T.read(q, v), rest, (t) => void process.stdout.write(t));
    case 'list': return cmdList(rest);
    case 'new': return cmdNew(rest);
    case 'feed': return cmdFeed(rest);
    case 'ack': return cmdAck(rest);
    case 'wait': return cmdWait(rest);
    case 'item': return cmdItem(rest);
    case 'initiative': return cmdInitiative(rest);
    case 'link': return cmdLink(rest, true);
    case 'unlink': return cmdLink(rest, false);
    case 'archive': return cmdArchive(rest, true);
    case 'restore': return cmdArchive(rest, false);
    case 'decision': return cmdDecision(rest);
    case 'verify': return cmdVerify();
    case 'set': return cmdSet(rest);
    case 'work': return cmdWork(rest);
    case 'info': return cmdInfo(rest);
    case 'mcp': return cmdMcp(rest);
    case 'import-seed': return plain(() => cmdImportSeed(rest));
    case 'snapshot': return plain(() => cmdSnapshot());
    case 'code': return cmdCode(rest);
    case 'bug-file': return cmdBugFile(rest);
    case 'link-merge': return cmdLinkMerge(rest);
    case 'more-owed': return cmdMoreOwed(rest);
    case 'stop-link': return cmdStopLink(rest);
    case 'links': return cmdLinks(rest);
    case 'comment': return cmdComment(rest);
    case 'research': return cmdResearch(rest);
    case 'extracted': return cmdExtracted(T, rest);
    case 'feature-doc': return cmdFeatureDoc(rest);
    case 'also': return cmdAlso(rest);
    case 'area': return cmdArea(rest);
    case 'recheck': return cmdRecheck(rest);
    case 'sync': return cmdSync(rest);
    case 'exists': return cmdExists(rest);
    case 'doctor': return cmdDoctor(rest);
    case 'runs': return cmdRuns(rest);
    case 'run': return cmdRun(rest);
    case 'bugs': return cmdBugs(rest);
    case 'tests': return cmdTests(rest);
    case 'outbox': return cmdOutbox(rest);
    case 'export': return plain(() => cmdExport(rest));
    case 'backup': return plain(() => cmdBackup(rest));
    case 'restore-graph': return plain(() => cmdRestoreGraph(rest));
    case 'migrate': return plain(() => cmdMigrate(rest));
    case 'migrate-round3': return plain(() => cmdMigrateRound3(rest));
    case 'migrate-round4': return plain(() => cmdMigrateRound4(rest));
    case 'migrate-round5': return plain(() => cmdMigrateRound5(rest));
    default:
      throw new UnknownCommand(unknownCommandText(USAGE, cmd));
  }
}

main().catch((e: unknown) => {
  if (e instanceof UnknownCommand) {
    // one line, not the whole help: a typo should not bury its own message under eighty lines
    process.stderr.write(`dragsilk: ${e.message}\n`);
    process.exitCode = 64;
  } else if (e instanceof Usage) {
    process.stderr.write(`dragsilk: ${e.message}\n\n${USAGE}\n`);
    process.exitCode = 64;
  } else if (e instanceof TrackError) {
    process.stderr.write(`dragsilk: ${e.message}\n`);
    process.exitCode = e instanceof Unreachable && OWN_EXIT.has(running) ? 4 : 1;
  } else if (QUIET_SYNC && running === 'sync') {
    process.stderr.write(`dragsilk: sync skipped (${e instanceof Error ? e.message : String(e)}); the next sync catches up\n`);
    process.exitCode = 0;
  } else {
    process.stderr.write(`dragsilk: unexpected error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    process.exitCode = 1;
  }
});
