// Small helpers the doctor's list files share (so each owner's file does not import the doctor itself for them).
import type { DoctorLineOut, DoctorListMaker, DoctorListOut } from './doctor.ts';

export const MAX_LINES = 200;
export const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
export const short = (sha: unknown): string => str(sha).slice(0, 8);

export const extra: DoctorListMaker[] = [];
export const core: { pos: number; m: DoctorListMaker }[] = [];
/**
 * Add a list to the doctor (the lists of the code check and of the judgements are added by their own modules). With `pos`
 * the list goes at that position ahead of the others (the commit contract's and the bugs' lists, which keep the order the
 * doctor had before they moved out); with none it comes after them, in the order it registered.
 */
export function registerDoctorList(m: DoctorListMaker, pos?: number): void {
  if (pos === undefined) extra.push(m);
  else core.push({ pos, m });
}

export type Made = Omit<DoctorListOut, 'count' | 'why'> & { total?: number };

export function list(key: string, title: string, o: { information?: boolean; beforeRule?: boolean }, lines: DoctorLineOut[]): Made {
  return { key, title, information: o.information === true, beforeRule: o.beforeRule === true, lines: lines.slice(0, MAX_LINES), total: lines.length };
}
