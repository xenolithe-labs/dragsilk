// THE declared data model (W176 C). Every label, edge type and property the tracker may write is listed here, once.
//   - the server refuses a write whose Cypher names anything that is not here (src/db/guard.ts, run by every transaction);
//   - `dragsilk doctor` lists any node, edge or property found in the database that this file does not know;
//   - a test checks every Cypher statement in src/ against it, and that every uniqueness constraint it asks for exists.
// graphql/schema.graphql says what a client may read and send; this file says what may be STORED. A new node type, edge type
// or property is a change to this file, reviewed as a change to the model.

export interface NodeSpec {
  /** All labels of the node (the first is the one the type is known by). */
  labels: readonly string[];
  /** Every property a node of this type may carry. */
  props: readonly string[];
  /** Rebuildable cache (not in the export, no Change rows): see src/lib/cache-types.ts. */
  cache?: true;
  /** Test knowledge: what a run did. Not in the export; rebuilt from the archived run files (src/lib/cache-types.ts). */
  observation?: true;
}
export interface EdgeSpec {
  from: readonly string[];
  to: readonly string[];
  props: readonly string[];
  cache?: true;
  observation?: true;
}

/** The line a record shows its neighbours, and where it came from (W210, W211). */
const LINE = ['summary', 'summarySource'] as const;

export const NODES: Readonly<Record<string, NodeSpec>> = {
  Project: { labels: ['Project'], props: ['id', 'title', 'status', 'position', 'created'] },
  Release: { labels: ['Release', 'Record'], props: ['id', 'uid', 'version', 'title', 'note', 'status', 'kind', 'position', ...LINE] },
  Initiative: { labels: ['Initiative', 'Record'], props: ['id', 'uid', 'title', 'titleKey', 'goal', 'status', 'position', 'created', 'repoSlug', ...LINE] },
  Item: { labels: ['Item', 'Record'], props: ['id', 'uid', 'title', 'description', 'status', 'group', 'archived', 'created', 'updated', 'myOrder', 'expectedArea', 'context', ...LINE] },
  Work: { labels: ['Work', 'Record'], props: ['id', 'uid', 'title', 'stage', 'state', 'waitingOn', 'waitingNote', 'model', 'brief', 'plan', 'next', 'claimedAt', 'updated', 'archived', 'fromCommit', 'context', 'leaseAgent', 'leaseSession', 'leaseMinutes', 'leaseSince', 'leaseUntil', 'leaseEnded', ...LINE] },
  Bug: {
    labels: ['Bug', 'Record'],
    props: ['id', 'uid', 'title', 'severity', 'status', 'kind', 'area', 'found', 'source', 'fixedIn', 'text', 'path', 'ownerSeverity', 'ownerReason', 'ownerSeverityAt', 'effectiveSeverity', 'severityPending', 'myOrder', 'syncRun', 'syncedAt', 'gone', 'stub', 'firstSeenHead', 'firstSeenAt', 'archived', 'expectedArea'],
  },
  Decision: { labels: ['Decision', 'Record'], props: ['id', 'uid', 'title', 'status', 'context', 'answer', 'answerNote', 'answeredAt', 'd', 'archived', 'history', 'recChanges', 'created', ...LINE] },
  Option: { labels: ['Option', 'Record'], props: ['id', 'uid', 'key', 'text', 'position'] },
  Evidence: { labels: ['Evidence', 'Record'], props: ['id', 'uid', 'file', 'kind', 'title', 'bytes', 'at', 'addedBy'] },
  Research: {
    labels: ['Research', 'Record'],
    props: ['id', 'uid', 'title', 'summary', 'date', 'state', 'stateBy', 'stateWho', 'origin', 'addedBy', 'at', 'gone', 'repo', 'path', 'url', 'vault', 'vaultPath', 'readme', 'badAbout', 'frontIssues', 'notShown', 'readKey'],
  },
  Comment: { labels: ['Comment', 'Record'], props: ['id', 'uid', 'text', 'at', 'by', 'system'] },
  // Extracted facts (I-133, D723): what a language model wrote from text, through an agent. Its own label, never `Record`, no uid and no
  // edge: subject, object and source are record uids held as properties, so no typed read reaches one (src/graph/extracted.ts).
  Extracted: { labels: ['Extracted'], props: ['id', 'statement', 'subject', 'object', 'source', 'quote', 'lines', 'quoteSeen', 'by', 'model', 'at', 'state', 'stateBy', 'stateAt', 'stateNote'] },
  Stage: { labels: ['Stage'], props: ['id', 'title', 'position'] },
  Check: { labels: ['Check'], props: ['id', 'name', 'result', 'note', 'at', 'run', 'runCommit', 'runAt'] },
  Review: { labels: ['Review'], props: ['id', 'kind', 'verdict', 'file', 'at'] },
  Note: { labels: ['Note'], props: ['id', 'kind', 'text', 'at', 'by'] },
  Agent: { labels: ['Agent'], props: ['id', 'model'] },
  /** One run of one agent (I-120, docs/protocol.md): no transcript, no secret, no path. */
  Session: { labels: ['Session'], props: ['id', 'agent', 'model', 'startedAt', 'lastSeen'] },
  Owner: { labels: ['Owner'], props: ['id'] },
  Branch: { labels: ['Branch'], props: ['id'] },
  Worktree: { labels: ['Worktree'], props: ['id', 'path', 'reference', 'refOrder'] },
  Queue: { labels: ['Queue'], props: ['id'] },
  Change: {
    labels: ['Change'],
    props: ['id', 'n', 'kind', 'ownerN', 'at', 'action', 'summary', 'from', 'to', 'by', 'undone', 'clientKey', 'keyAction', 'keyHash', 'undo', 'resultId', 'resultMessage', 'pickedUpAt', 'pickedUpBy', 'pickedUpNote', 'device'],
  },
  Counter: { labels: ['Counter'], props: ['id', 'value', 'lock'] },
  Meta: {
    labels: ['Meta'],
    props: ['id', 'bugSyncAt', 'bugSyncProblems', 'lastExportAt', 'lastBackupAt', 'exportProblem', 'backupProblem', 'r4Comments', 'round3Retired', 'round3Groups', 'releaseRename', 'projectsRepoint', 'codeGeneration', 'migration', 'removedStubs', 'dataHomeId', 'dataHome'],
  },
  Judgement: { labels: ['Judgement'], props: ['id', 'kind', 'verdict', 'by', 'at', 'bug', 'repo', 'path', 'lines', 'symbol', 'confidence', 'sha', 'scope', 'item', 'area', 'folder', 'intention', 'feature', 'slug', 'initiative', 'research', 'target', 'machine', 'runId', 'stage', 'signature', 'class', 'note', 'state', 'project'] },
  // ── observations (test knowledge, S1): what a run did. Written by the run import, never by `mutate`; rebuilt from data/runs/ ──
  Run: { labels: ['Run'], observation: true, props: ['id', 'machine', 'runId', 'repo', 'tool', 'level', 'mode', 'commit', 'tree', 'dirty', 'startedAt', 'finishedAt', 'durationMs', 'result', 'narrowed', 'narrowedHow', 'workers', 'timeToFirstFailureMs', 'failedStage', 'failedAt', 'loadRecorded', 'stalls', 'oomKills', 'minMemAvailableKiB', 'manifestSha256', 'schema', 'importedAt', 'project', 'work', 'line', 'source', 'tiersAsked', 'failuresCapped', 'rawState', 'rawBytes', 'rawWholeBytes', 'rawSha256', 'rawFileNames', 'rawFileSizes', 'rawAt', 'rawLimitMb'] },
  StageResult: { labels: ['StageResult'], observation: true, props: ['id', 'runKey', 'stage', 'tier', 'status', 'whyKind', 'whyText', 'startedAt', 'durationMs', 'queueMs', 'failedAt', 'ran', 'passed', 'failed', 'skipped', 'flaky', 'heldFailing', 'label', 'detail', 'countsRecorded', 'position'] },
  Failure: { labels: ['Failure'], observation: true, props: ['id', 'runKey', 'stage', 'testKey', 'attempt', 'outcome', 'durationMs', 'retriedBy', 'errorLine', 'signature', 'pixels', 'ratio', 'file', 'title', 'project', 'at', 'tier'] },
  Test: { labels: ['Test'], observation: true, props: ['id', 'repo', 'tier', 'file', 'project', 'title', 'firstFailedAt', 'fails', 'flakes', 'lastFailRun', 'lastFailAt'] },
  Machine: { labels: ['Machine'], observation: true, props: ['id', 'name', 'os'] },
  Tier: { labels: ['Tier'], observation: true, props: ['id', 'name', 'levelGuess'] },
  RunFile: { labels: ['RunFile'], observation: true, props: ['id', 'machine', 'folder', 'state', 'reason', 'manifestSha256', 'seenAt', 'runKey', 'adapter', 'fingerprint'] },
  // ── the cache (rebuilt by sync and the registry import; never in the export) ──
  Repository: {
    labels: ['Repository'],
    cache: true,
    props: ['id', 'name', 'lastSyncAt', 'preRuleCount', 'preRuleSample', 'refusedPaths', 'registryAt', 'registryGenerated', 'registryInitiatives', 'registryIssues', 'registryKey', 'researchKey', 'researchRead', 'registryRef', 'registrySha', 'registrySource', 'factsRev', 'releaseTags', 'ruleProblem', 'ruleStart', 'ruleStartAt', 'skippedRefs', 'tips'],
  },
  Commit: { labels: ['Commit'], cache: true, props: ['id', 'repo', 'sha', 'at', 'subject', 'type', 'workSlug', 'bugIds', 'bugNone', 'bulk', 'dateBad', 'filesChanged', 'malformed', 'merge', 'mergeBranch', 'mergedInto', 'underRule', 'author', 'body', 'parents', 'trailers', 'tags', 'truncated', 'stubWork', 'inRefs'] },
  File: { labels: ['File'], cache: true, props: ['id', 'repo', 'path'] },
  Folder: { labels: ['Folder'], cache: true, props: ['id', 'repo', 'path'] },
  Package: { labels: ['Package'], cache: true, props: ['id', 'repo', 'name', 'folder', 'discovered'] },
  Feature: { labels: ['Feature'], cache: true, props: ['id', 'area', 'package', 'edition', 'status', 'since', 'initiative', 'slice', 'description', 'docsMissing', 'patternFiles', 'name', 'exercisedBy', 'docs', 'coverage', 'agent', 'agentState', 'agentReason', 'domain', 'ref', 'sha', 'notedPackages', 'agentTool', 'oddPackages', 'patterns', 'repo', 'uid', 'initiativeSlug'] },
  Domain: { labels: ['Domain'], cache: true, props: ['id', 'name', 'uid'] },
  FilePattern: { labels: ['FilePattern'], cache: true, props: ['id', 'repo', 'glob'] },
  Document: { labels: ['Document'], cache: true, props: ['id', 'repo', 'path', 'type'] },
  Tool: { labels: ['Tool'], cache: true, props: ['id', 'name', 'command', 'state', 'title'] },
  Command: { labels: ['Command'], cache: true, props: ['id', 'name'] },
};

const DATED = ['at', 'since'] as const;
/** Validity on a link (I-118, docs/protocol.md): when it became true and when the tracker learned it. Absent = true since its record was created. */
const VALID = ['validFrom', 'learnedAt'] as const;

export const EDGES: Readonly<Record<string, EdgeSpec>> = {
  OF_PROJECT: { from: ['Release', 'Initiative', 'Decision', 'Research', 'Bug', 'Repository', 'Run'], to: ['Project'], props: [] },
  IN_RELEASE: { from: ['Item'], to: ['Release'], props: ['position', 'since'] },
  IN_INITIATIVE: { from: ['Item'], to: ['Initiative'], props: ['position', 'since'] },
  GROUP_IN: { from: ['Initiative'], to: ['Release'], props: ['position', 'since'] },
  FOR_RELEASE: { from: ['Work'], to: ['Release'], props: [] },
  BUILDS: { from: ['Work'], to: ['Item'], props: [...VALID] },
  COVERS: { from: ['Item'], to: ['Bug'], props: [...VALID] },
  ABOUT: { from: ['Decision', 'Research'], to: ['Work', 'Item', 'Bug', 'Release', 'Initiative', 'Feature', 'Domain', 'Decision', 'Research'], props: ['at', 'source', 'state', 'by', ...VALID] },
  ALSO_ABOUT: { from: ['Comment'], to: ['Work', 'Item', 'Bug', 'Decision', 'Initiative', 'Release', 'Research'], props: ['source', 'by', 'at', 'removed'] },
  CONCERNS: { from: ['Decision'], to: ['Release'], props: [] },
  OF: { from: ['Option'], to: ['Decision'], props: [] },
  RECOMMENDS: { from: ['Decision'], to: ['Option'], props: [] },
  ANSWERED_WITH: { from: ['Decision'], to: ['Option'], props: ['at'] },
  HOLDS: { from: ['Bug'], to: ['Release'], props: [] },
  FOUND_BY: { from: ['Bug'], to: ['Work'], props: [] },
  SEEN_IN: { from: ['Bug'], to: ['Worktree'], props: ['severity', 'status', 'at'] },
  SHOWS: { from: ['Evidence'], to: ['Work', 'Item', 'Bug', 'Decision', 'Option', 'Release', 'Initiative'], props: ['role'] },
  COMMENT_ON: { from: ['Comment'], to: ['Work', 'Item', 'Bug', 'Decision', 'Initiative', 'Release'], props: [] },
  AT_STAGE: { from: ['Work'], to: ['Stage'], props: ['since'] },
  ON_BRANCH: { from: ['Work'], to: ['Branch'], props: [] },
  IN_WORKTREE: { from: ['Work'], to: ['Worktree'], props: [] },
  WORKED_BY: { from: ['Work'], to: ['Agent'], props: ['since'] },
  RAN_FOR: { from: ['Check', 'Run'], to: ['Work'], props: ['source'] },
  REVIEWED: { from: ['Review'], to: ['Work'], props: [] },
  NOTE_ON: { from: ['Note'], to: ['Work'], props: [] },
  CHECKS_OUT: { from: ['Worktree'], to: ['Branch'], props: [] },
  CARRIES: { from: ['Worktree'], to: ['Release'], props: [] },
  QUEUED: { from: ['Item', 'Bug'], to: ['Queue'], props: ['position', 'at'] },
  CHANGED: { from: ['Change'], to: ['Release', 'Item', 'Work', 'Bug', 'Decision', 'Option', 'Evidence', 'Queue', 'Initiative', 'Research', 'Comment'], props: ['at', 'fromRelease', 'toRelease', 'fromPosition', 'toPosition', 'fromInitiative', 'toInitiative'] },
  MADE_BY: { from: ['Change'], to: ['Agent', 'Owner'], props: ['at'] },
  NEXT: { from: ['Change'], to: ['Change'], props: [] },
  IN_SESSION: { from: ['Change'], to: ['Session'], props: [] },
  SESSION_OF: { from: ['Session'], to: ['Agent'], props: [] },
  UNDOES: { from: ['Change'], to: ['Change'], props: [] },
  SUPERSEDED_BY: { from: ['Research'], to: ['Research'], props: ['source', 'by'] },
  /** I-117: "this work depends on that work" (that one blocks this one). Design: docs/protocol.md. */
  DEPENDS_ON: { from: ['Work'], to: ['Work'], props: ['since', 'by'] },
  // a link that stopped being true (I-118): the live edge is replaced by this one, which keeps the type it had and its times
  STOPPED_LINK: { from: ['Work', 'Item', 'Decision'], to: ['Item', 'Bug', 'Work'], props: ['type', ...VALID, 'stoppedAt', 'stopLearnedAt', 'stoppedBy', 'reason'] },
  // ── observations ──
  ON_MACHINE: { from: ['Run'], to: ['Machine'], props: [], observation: true },
  PART_OF: { from: ['StageResult'], to: ['Run'], props: [], observation: true },
  OF_TIER: { from: ['StageResult'], to: ['Tier'], props: [], observation: true },
  IN_STAGE: { from: ['Failure'], to: ['StageResult'], props: [], observation: true },
  OF_TEST: { from: ['Failure'], to: ['Test'], props: [], observation: true },
  AT_COMMIT: { from: ['Run'], to: ['Commit'], props: [], observation: true },
  // ── the cache ──
  IN_REPO: { from: ['Commit', 'File', 'Folder', 'Package', 'Document', 'FilePattern'], to: ['Repository'], props: [], cache: true },
  CHANGES: { from: ['Commit'], to: ['File'], props: ['status', 'from'], cache: true },
  FOR_WORK: { from: ['Commit'], to: ['Work'], props: ['source'], cache: true },
  FIXES: { from: ['Commit'], to: ['Bug'], props: ['source'], cache: true },
  MENTIONS: { from: ['Commit'], to: ['Bug'], props: [], cache: true },
  MERGED_BY: { from: ['Work'], to: ['Commit'], props: ['branch', 'into'], cache: true },
  TAGGED: { from: ['Release'], to: ['Commit'], props: ['tag'], cache: true },
  OBSERVED_AT: { from: ['Bug'], to: ['Commit'], props: ['uncommitted', 'bulkImport', 'textHash'], cache: true },
  ABOUT_FILE: { from: ['Bug'], to: ['File'], props: ['lines', 'symbol', 'at', 'confidence', 'source', 'confirmed', 'observedAt', 'path'], cache: true },
  MOVED_TO: { from: ['File'], to: ['File'], props: ['commit'], cache: true },
  PROVED_BY: { from: ['Feature'], to: ['File'], props: [], cache: true },
  OWNED_BY: { from: ['Feature'], to: ['Package'], props: ['note'], cache: true },
  IN_DOMAIN: { from: ['Feature'], to: ['Domain'], props: [], cache: true },
  EXERCISED_BY: { from: ['Feature'], to: ['FilePattern'], props: [], cache: true },
  DOCUMENTED_BY: { from: ['Feature'], to: ['Document'], props: ['source', 'anchor', 'state', 'note'], cache: true },
  IMPLEMENTS: { from: ['Command'], to: ['Feature'], props: ['shared'], cache: true },
  AGENT_TOOL: { from: ['Feature'], to: ['Tool'], props: ['state'], cache: true },
};
void DATED;

export const ALL_LABELS: ReadonlySet<string> = new Set(Object.values(NODES).flatMap((n) => n.labels));
export const ALL_EDGE_TYPES: ReadonlySet<string> = new Set(Object.keys(EDGES));
/** Every property name of any node or edge: what a write statement may name. */
export const ALL_PROPS: ReadonlySet<string> = new Set([...Object.values(NODES).flatMap((n) => n.props), ...Object.values(EDGES).flatMap((e) => e.props)]);

/** The node type a set of labels is, by its first declared label that is not `Record` (null when none). */
export function nodeTypeOf(labels: readonly string[]): string | null {
  for (const [name, spec] of Object.entries(NODES)) {
    if (spec.labels.length === labels.length && spec.labels.every((l) => labels.includes(l))) return name;
  }
  return null;
}
