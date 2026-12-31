// Checks a stage owes (item I-123, docs/project-files.md). A project profile may say, per stage, which
// checks a work item owes before it leaves that stage: `"owed_checks": { "build": ["typecheck"] }`. The neutral default is
// none, so a profile without the key (and an installation without profiles) owes nothing and shows nothing.
// Read only. The profile loader (brief 3a) owns reading `project.json`; this file owns the one key and how it is read.
import { z } from 'zod';
import { read, type App } from './core.ts';
import { Refusal, notFound } from './errors.ts';
import { resolveAs } from './ids.ts';
import { projectOfUid } from './projects.ts';
import { STAGES } from './work.ts';
import type { Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** The profile key `owed_checks` (format 1). Brief 3a's `ProjectSchema` takes it as `owed_checks: OwedChecksSchema.optional()`. */
export const OwedChecksSchema = z
  .partialRecord(z.enum(STAGES), z.array(z.string().trim().min(1).max(200)).max(50))
  .describe('Per stage, the names of the checks a work item owes before it leaves that stage. Default: none.');
export type OwedChecks = z.infer<typeof OwedChecksSchema>;

/** The part of a loaded profile this file reads. `app.profiles` is brief 3a's (`LoadedProfile[]`); until it exists there are none. */
interface ProfileView {
  id: string;
  profile: unknown;
}

/** Each project's owed checks, from the loaded profiles. A profile with no key, or one the loader let through malformed, owes nothing here. */
export function owedByProject(app: App): Map<string, OwedChecks> {
  // A narrowed read, not a field of App: brief 3a adds `profiles: readonly LoadedProfile[]` to App (a one-line touch that is
  // theirs). Until then this reads undefined and every project owes nothing, which is the neutral default.
  const profiles = (app as App & { profiles?: readonly ProfileView[] }).profiles ?? [];
  const out = new Map<string, OwedChecks>();
  for (const p of profiles) {
    const raw = p.profile !== null && typeof p.profile === 'object' ? (p.profile as Record<string, unknown>)['owed_checks'] : undefined;
    if (raw === undefined) continue;
    const parsed = OwedChecksSchema.safeParse(raw);
    if (parsed.success && Object.values(parsed.data).some((names) => names !== undefined && names.length > 0)) out.set(p.id, parsed.data);
  }
  return out;
}

const stageIndex = (s: string): number => (STAGES as readonly string[]).indexOf(s);

export interface OwedCheckOut {
  /** The stage that owes it. */
  stage: string;
  name: string;
  /** The work is past that stage, so the check should be there by now. */
  due: boolean;
  /** pass | fail | not-run, or null when no check of that name was recorded. */
  result: string | null;
  /** The check names a run, and that proof is for the result as it stands (`runAt = at`). */
  proved: boolean;
}

export interface OwedChecksOut {
  work: string;
  stage: string;
  project: string | null;
  checks: OwedCheckOut[];
}

/** The owed checks of one work item, in stage order, each with what is recorded against it. */
export async function owedChecksOfWork(tx: Tx, owed: Map<string, OwedChecks>, work: { id: string; uid: string; stage: string }): Promise<OwedChecksOut> {
  const project = owed.size > 0 ? await projectOfUid(tx, work.uid) : null;
  const decl = project !== null ? owed.get(project) : undefined;
  if (decl === undefined) return { work: work.id, stage: work.stage, project, checks: [] };
  const recorded = new Map<string, { result: string; proved: boolean }>();
  for (const r of await tx.all(`MATCH (c:Check)-[:RAN_FOR]->(:Work {id: $w}) RETURN c.name AS name, c.result AS result, (c.run IS NOT NULL AND c.runAt = c.at) AS proved`, { w: work.id })) {
    recorded.set(str(r['name']), { result: str(r['result']), proved: r['proved'] === true });
  }
  const at = stageIndex(work.stage);
  const checks: OwedCheckOut[] = [];
  for (const stage of STAGES) {
    for (const name of decl[stage] ?? []) {
      const have = recorded.get(name);
      checks.push({ stage, name, due: at > stageIndex(stage), result: have?.result ?? null, proved: have?.proved === true });
    }
  }
  return { work: work.id, stage: work.stage, project, checks };
}

/** `Query.owedChecks(id)`: the checks the work's project says its stages owe, and what is recorded. */
export function owedChecksFor(app: App, id: string): Promise<OwedChecksOut> {
  return read(app, async (tx) => {
    let ref;
    try {
      ref = await resolveAs(tx, id, ['work'], 'id');
    } catch (e) {
      if (e instanceof Refusal && e.code === 'NOT_FOUND') return notFound(`unknown work item "${String(id).replace(/[\u0000-\u001f]/g, ' ').slice(0, 80)}"`);
      throw e;
    }
    const w = await tx.one(`MATCH (w:Work {id: $id}) RETURN w.stage AS stage`, { id: ref.id });
    return owedChecksOfWork(tx, owedByProject(app), { id: ref.id, uid: ref.uid, stage: str(w?.['stage']) });
  });
}
