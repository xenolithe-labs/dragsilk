// The hand-written resolvers for every field of Query and Mutation in graphql/schema.graphql. Each one calls the
// function of its area module; a Refusal becomes a GraphQL error with a code (BAD_INPUT, NOT_FOUND, REFUSED).
import type { GraphQLFieldResolver } from 'graphql';
import { hashArgs, read, type App, type Caller, type Done } from './core.ts';
import { Refusal, toGraphQLError } from './errors.ts';
import * as plan from './plan.ts';
import * as bugs from './bugs.ts';
import * as decisions from './decisions.ts';
import * as evidence from './evidence.ts';
import * as work from './work.ts';
import * as claims from './claims.ts';
import * as workOwed from './work-owed.ts';
import * as validity from './validity.ts';
import * as history from './history.ts';
import * as sync from './sync.ts';
import * as initiatives from './initiatives.ts';
import * as releases from './releases.ts';
import * as boards from './boards.ts';
import { importLegacy } from './sync-legacy.ts';
import { syncNow, requestSync, wantSync } from '../sync/run.ts';
import { repoNameOfPath } from '../sync/git.ts';
import { SHA_RE } from '../git/patterns.ts';
import * as stubs from './round4-stubs.ts';
import * as workStubs from '../sync/stubs.ts';
import * as code from './code-check.ts';
import * as links from './code-links.ts';
import * as pictures from './pictures.ts';
import { buildDoctor } from './doctor.ts';
import { workFactsOut } from './work-facts-out.ts';
import { effectiveWaitingOn, turnOf, turnsOut } from './turns.ts';
import { findRecords } from './find.ts';
import './doctor-features.ts';
import './doctor-research.ts';
import './doctor-round5.ts';
import './doctor-facts.ts';
import './doctor-run-checks.ts';
import './doctor-runs.ts';
import * as checkRuns from './check-runs.ts';
import { owedChecksFor } from './owed-checks.ts';
import * as featureReads from './features.ts';
import * as research from './research.ts';
import * as featureLinks from './feature-links.ts';
import * as projects from './projects.ts';
import * as context from './context.ts';
import { contextRead } from './context-read.ts';
import * as summary from './summary.ts';
import * as runsGraph from './runs.ts';
import * as runsRead from '../runs/read.ts';
import * as runsReport from '../runs/report.ts';
import * as workDeps from './work-deps.ts';
import * as extracted from './extracted.ts';

type Resolver = GraphQLFieldResolver<unknown, unknown>;

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof Refusal) throw toGraphQLError(e);
    throw e;
  }
}

// graphql-js hands the resolver its arguments as an untyped object: the schema has already checked their shape, and
// each area function checks their meaning. This one cast is where the untyped object meets the typed function.
// It also stamps the caller with where the call came from (the page or not) and with the mutation's name and a hash of
// its arguments: the client cannot set those, they are not in the GraphQL input type.
export interface GqlContext {
  app?: App;
  /** The request came from the owner's page (see server.ts). */
  fromPage?: boolean;
  /** The name of the paired device the request came from (from its cookie), or null: the computer. */
  device?: string | null;
  /** The request came over the loopback connection: a process on this computer (as /api/network, /api/pairing and /api/devices decide it). Absent = not known = not the computer. */
  mac?: boolean;
}
const m = <A extends { caller: Caller }>(app: App, fn: (app: App, a: A) => Promise<Done>): Resolver => (_p, args, ctx, info) => {
  const { caller, ...rest } = args as unknown as A;
  const stamped = { ...caller, transport: (ctx as GqlContext | null)?.fromPage === true ? 'page' : 'other', device: (ctx as GqlContext | null)?.device ?? null, action: info.fieldName, argsHash: hashArgs(rest) } as Caller;
  return guard(fn(app, { ...(args as unknown as A), caller: stamped }));
};

/** `syncNow`: the arguments are checked, then the run is awaited, or only requested under `quiet`. `path` is matched by the git layer (slice 1); it is never run. */
async function syncCall(app: App, x: { path?: string | null; since?: string | null; quiet?: boolean | null }): Promise<Done> {
  if (x.path != null && (x.path.length > 4096 || x.path.includes('\0'))) throw new Refusal('"path" is not a folder path', 400, 'BAD_INPUT');
  if (x.since != null && !SHA_RE.test(x.since)) throw new Refusal('"since" must be a commit id (7 to 40 lower case hex digits)', 400, 'BAD_INPUT');
  wantSync(app, { repo: x.path ? await repoNameOfPath(app, x.path) : null, since: x.since ?? null });
  return x.quiet === true ? requestSync(app, 'bug sync') : syncNow(app, 'bug sync');
}

export function buildResolvers(app: App): Record<string, Record<string, Resolver>> {
  const rel = (name: 'changed' | 'madeBy' | 'next' | 'previous' | 'undoes'): Resolver => (parent) => {
    const p = parent as Record<string, unknown>;
    // The generated reads fill these fields themselves; a hand-written Query returns bare Change properties.
    if (Array.isArray(p[name])) return p[name];
    return history.changeRelation(app, String(p['id']), name);
  };
  return {
    Query: {
      health: () => history.health(app),
      findRecords: (_p, args) => guard(findRecords(app, args as { q: string; limit?: number | null })),
      ownerChanges: (_p, args) => guard(history.ownerChanges(app, args as { all?: boolean })),
      history: (_p, args) => guard(history.history(app, args as { id: string; limit?: number })),
      link: (_p, args) => guard(history.link(app, args as { id: string })),
      initiativeBoard: () => guard(boards.initiativeBoard(app)),
      initiativeDetail: (_p, args) => guard(boards.initiativeDetail(app, args as { id: string })),
      releaseBoard: () => guard(boards.releaseBoard(app)),
      roadmapBoard: () => guard(boards.roadmapBoard(app)),
      ownerHistory: (_p, args) => guard(boards.ownerHistory(app, args as { moves?: boolean; limit?: number; before?: number })),
      bugCode: (_p, args) => guard(code.bugCode(app, args as { id: string })),
      recordCode: (_p, args) => guard(code.recordCode(app, args as { id: string })),
      commentList: (_p, args) => guard(code.commentList(app, args as { limit?: number | null; before?: string | null; about?: string | null })),
      doctor: () => buildDoctor(app),
      workFacts: () => guard(workFactsOut(app)),
      turns: () => guard(turnsOut(app)),
      featureList: (_p, args) => guard(featureReads.featureList(app, args as featureReads.FeatureFilter)),
      featurePage: (_p, args) => guard(featureReads.featurePage(app, args as { id: string })),
      recordFeatures: (_p, args) => guard(featureReads.recordFeatures(app, args as { id: string })),
      researchAbout: (_p, args) => guard(research.researchAbout(app, String((args as { id: string }).id))),
      researchList: (_p, args) => guard(research.researchList(app, args as Parameters<typeof research.researchList>[1])),
      researchPage: (_p, args) => guard(research.researchPage(app, args as { id: string })),
      researchCheck: (_p, _args, ctx) => guard(research.researchCheck(app, { mac: (ctx as GqlContext | null)?.mac === true })),
      initiativeMap: () => guard(featureReads.initiativeRows(app)),
      contextBundle: (_p, args) => guard(context.contextBundle(app, String((args as { id: string }).id))),
      validLinks: (_p, args) => guard(validity.validLinks(app, args as { of?: string | null; asOf?: string | null; stopped?: boolean | null })),
      projectOf: (_p, args) => guard(read(app, (tx) => projects.projectOfId(tx, String((args as { id: string }).id)))),
      runs: (_p, args) => guard(runsRead.runsList(app, args as runsRead.RunFilter)),
      run: (_p, args) => guard(runsRead.runPage(app, ((args as { machine?: string | null }).machine ?? null), String((args as { runId: string }).runId))),
      bugsFoundBy: (_p, args) => guard(runsReport.bugsFoundBy(app, (args as { since?: string | null }).since ?? null, (args as { project?: string | null }).project ?? null)),
      workClaim: (_p, args) => guard(claims.workClaim(app, String((args as { id: string }).id))),
      agentSession: (_p, args) => guard(claims.agentSession(app, String((args as { id: string }).id))),
      testSystemReport: async (_p, args) => {
        const r = await guard(runsReport.testsReport(app, { since: (args as { since?: string | null }).since ?? null }));
        return { asOf: r.asOf, json: JSON.stringify(r) };
      },
      contextRead: (_p, args) => guard(contextRead(app, args as { id: string; budget?: number | null })),
      readyWork: () => guard(workDeps.readyWork(app)),
      owedChecks: (_p, args) => guard(owedChecksFor(app, String((args as { id: string }).id))),
      extractedFacts: (_p, args) => guard(extracted.extractedFacts(app, args as extracted.ListArgs)),
    },
    // the derived release of a work (graphql/schema.graphql: no @cypher in this schema, see test/security-server.test.ts)
    Release: { derivedWork: (parent) => boards.releaseWork(app, String((parent as Record<string, unknown>)['id'])) },
    Work: {
      inRelease: (parent) => boards.workRelease(app, String((parent as Record<string, unknown>)['id'])),
      turn: (parent, _a, ctx) => turnOf(app, ctx, String((parent as Record<string, unknown>)['id'])),
      effectiveWaitingOn: async (parent, _a, ctx) => {
        const p = parent as Record<string, unknown>;
        if (p['state'] !== 'waiting') return null;
        const typed = typeof p['waitingOn'] === 'string' ? p['waitingOn'] : null;
        return effectiveWaitingOn(typed, (await turnOf(app, ctx, String(p['id']))) ?? undefined);
      },
    },
    Decision: { turn: (parent, _a, ctx) => turnOf(app, ctx, String((parent as Record<string, unknown>)['id'])) },
    Bug: {
      pictures: (parent) => guard(pictures.pictures(app, String((parent as Record<string, unknown>)['id']))),
      thumbnail: (parent) => guard(pictures.thumbnail(app, String((parent as Record<string, unknown>)['id']))),
      codeMarker: (parent) => code.codeMarker(app, String((parent as Record<string, unknown>)['id'])),
    },
    Comment: { also: (parent) => code.alsoOf(app, String((parent as Record<string, unknown>)['id'])) },
    Change: { changed: rel('changed'), madeBy: rel('madeBy'), next: rel('next'), previous: rel('previous'), undoes: rel('undoes') },
    Mutation: {
      setBugSeverity: m(app, bugs.setBugSeverity),
      queueAdd: m(app, plan.queueAdd),
      queueRemove: m(app, plan.queueRemove),
      queueMove: m(app, plan.queueMove),
      myOrderMove: m(app, plan.myOrderMove),
      roadmapMove: m(app, plan.roadmapMove),
      addItem: m(app, plan.addItem),
      editItem: m(app, plan.editItem),
      linkItem: m(app, plan.linkItem),
      unlinkItem: m(app, plan.unlinkItem),
      answerDecision: m(app, decisions.answerDecision),
      acceptRecommendation: m(app, decisions.acceptRecommendation),
      comment: m(app, evidence.comment),
      archive: m(app, plan.archive),
      restore: m(app, plan.restore),
      undo: m(app, history.undo),
      addEvidence: m(app, evidence.addEvidence),
      editEvidence: m(app, evidence.editEvidence),
      linkEvidence: m(app, evidence.linkEvidence),
      unlinkEvidence: m(app, evidence.unlinkEvidence),
      newWork: m(app, work.newWork),
      claimWork: m(app, work.claimWork),
      setStage: m(app, work.setStage),
      recordCheck: m(app, work.recordCheck),
      proveCheck: m(app, checkRuns.proveCheck),
      recordReview: m(app, work.recordReview),
      addNote: m(app, work.addNote),
      linkBug: m(app, work.linkBug),
      handBack: m(app, work.handBack),
      renewLease: m(app, claims.renewLease),
      ask: m(app, decisions.ask),
      editDecision: m(app, decisions.editDecision),
      recommendDecision: m(app, decisions.recommendDecision),
      logDecision: m(app, decisions.logDecision),
      setItemStatus: m(app, plan.setItemStatus),
      newInitiative: m(app, initiatives.newInitiative),
      editInitiative: m(app, initiatives.editInitiative),
      setItemInitiative: m(app, initiatives.setItemInitiative),
      initiativeStepMove: m(app, initiatives.initiativeStepMove),
      initiativeOrderMove: m(app, initiatives.initiativeOrderMove),
      moveItems: m(app, releases.moveItems),
      releaseGroupMove: m(app, releases.releaseGroupMove),
      addRelease: m(app, releases.addRelease),
      setSummary: m(app, summary.setSummary),
      removeStub: m(app, workStubs.removeStub),
      undoAgentChange: m(app, history.undoAgentChange),
      editRelease: m(app, releases.editRelease),
      releaseOrderMove: m(app, releases.releaseOrderMove),
      closeRelease: m(app, releases.closeRelease),
      acknowledge: m(app, history.acknowledge),
      syncWorktrees: m(app, sync.syncWorktrees),
      syncBugs: m(app, sync.syncBugs),
      importLegacy: m(app, importLegacy),
      // whoever asks, the sync is the sync's own change: its Agent node is `bug sync`, not a second `owner`
      syncNow: m(app, (a: App, x: { path?: string | null; since?: string | null; quiet?: boolean | null; caller: Caller }) => syncCall(a, x)),
      linkBugFile: m(app, links.linkBugFile),
      unlinkBugFile: m(app, links.unlinkBugFile),
      recheckBugFile: m(app, links.recheckBugFile),
      linkMerge: m(app, links.linkMerge),
      setWorkOwed: m(app, workOwed.setWorkOwed),
      stopLink: m(app, validity.stopLink),
      commentAlso: m(app, links.commentAlso),
      commentAlsoRemove: m(app, links.commentAlsoRemove),
      setExpectedArea: m(app, links.setExpectedArea),
      removeExpectedArea: m(app, links.removeExpectedArea),
      setFeatureDocument: m(app, featureLinks.setFeatureDocument),
      addResearch: m(app, research.addResearch),
      researchAlso: m(app, research.researchAlso),
      researchRemove: m(app, research.researchRemove),
      researchSupersede: m(app, research.researchSupersede),
      setInitiativeRepoSlug: m(app, featureLinks.setInitiativeRepoSlug),
      setRunCause: m(app, runsGraph.setRunCause),
      importRuns: m(app, runsGraph.importRunsMutation),
      addDependency: m(app, workDeps.addDependency),
      removeDependency: m(app, workDeps.removeDependency),
      addExtractedFact: m(app, extracted.addExtractedFact),
      confirmExtractedFact: m(app, extracted.confirmExtractedFact),
      dismissExtractedFact: m(app, extracted.dismissExtractedFact),
    },
  };
}
