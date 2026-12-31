// Judgements (design note 10.1): what a person or an agent decided about code links, documents and expected areas. They
// are `Judgement` records in the export, the backup and History, keyed by stable values (never a cache node's id), and
// they survive a rebuild of the cache. The writes are in code-links.ts; this file is the store-level door for the
// judgements that have no mutation yet (a document of a feature: slice 2 adds its mutation).
import type { App, Caller, Done } from './core.ts';
import { recordDocJudgement, type DocJudgement } from './code-links.ts';

export type JudgementInput = DocJudgement;
export type { DocJudgement };

export function recordJudgement(app: App, caller: Caller, j: JudgementInput): Promise<Done> {
  return recordDocJudgement(app, caller, j);
}
