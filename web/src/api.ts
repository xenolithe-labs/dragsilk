// The page's only door to the server: GraphQL (graph.ts) behind the same names the views have always used.
import type { BugCopy, BugOverlay, BugRow, Change, Decision, DecisionRow, EditAction, EditResult, Evidence, Item, StateResponse, Work } from '../../src/lib/types.ts';
import { ApiError, assemble, bugOverlayOf, gql, loadRecord, loadState, mutate, newKey, noCopies, parseRecord, syncNow, uploadFile, type Raw, type RecordDetail } from './graph.ts';

export { ApiError };

export interface Section {
  name: string;
  text: string;
}
export interface TextRecord<K extends 'work' | 'item' | 'decision', R> {
  kind: K;
  id: string;
  record: R;
  head: string;
  sections: Section[];
  pending: Change[];
  evidence: Evidence[];
}
export interface BugRecord {
  kind: 'bug';
  id: string;
  row: BugRow;
  markdown: string;
  copies: BugCopy[];
  overlay: BugOverlay | null;
  pending: Change[];
  evidence: Evidence[];
}
export interface EvidenceRecord {
  kind: 'evidence';
  id: string;
  record: Evidence;
  pending: Change[];
}
export type RecordResponse = TextRecord<'work', Work> | TextRecord<'item', Item> | TextRecord<'decision', Decision> | BugRecord | EvidenceRecord;
export type { DecisionRow };

/** What `dragsilk snapshot` embeds: the answers of the page's query documents, the detail of each record, small pictures as data URIs. */
export interface SnapshotData {
  raw: Raw;
  /** The answer of record.graphql for each record id. */
  records: Record<string, any>;
  /** Evidence file name to a data: URI (pictures under 300 KB only). */
  files: Record<string, string>;
  made: string;
}

declare global {
  interface Window {
    __SNAPSHOT__?: SnapshotData;
  }
}

const embedded = typeof window !== 'undefined' ? window.__SNAPSHOT__ : undefined;
/** The same state the live page assembles, from the embedded answers. */
export const snapshot = embedded ? { ...embedded, state: assemble(embedded.raw, embedded.made) } : undefined;
export const readOnly = snapshot !== undefined;

export const getState = async (): Promise<StateResponse> => (snapshot ? snapshot.state : loadState());

/** The detail of one record as the graph gives it (the item page, attachments, comments, history). */
export const getDetail = async (id: string): Promise<RecordDetail> => {
  if (snapshot) {
    const d = snapshot.records[id];
    if (!d) throw new ApiError('This snapshot does not carry the text of this record.', 404, 'NOT_FOUND');
    return parseRecord(id, d);
  }
  return loadRecord(id);
};

const sec = (name: string, text: string): Section[] => (text.trim() ? [{ name, text }] : []);
const stamp = (v: string): string => {
  const d = new Date(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return Number.isNaN(d.getTime()) ? v : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** A record body in the shape the Work, Bugs and Decisions views read. */
export const getRecord = async (id: string): Promise<RecordResponse> => {
  const r = await getDetail(id);
  const d = r.data;
  const comments = (d.comments ?? []) as { at: string; by: string; text: string }[];
  const commentLines = comments.map((c) => `- ${stamp(c.at)} ${c.by}: ${String(c.text).replace(/\n+/g, ' ')}`).join('\n');
  if (r.kind === 'bug') return { kind: 'bug', id, row: d, markdown: String(d.text ?? ''), copies: noCopies, overlay: bugOverlayOf(d), pending: [], evidence: [] };
  if (r.kind === 'evidence') return { kind: 'evidence', id, record: d, pending: [] };
  if (r.kind === 'work') {
    const notes = (d.notes ?? []) as { kind: string; text: string; at: string; by: string }[];
    const lines = (k: string) => notes.filter((n) => n.kind === k).map((n) => `- ${stamp(n.at)}${n.by ? ` ${n.by}` : ''}: ${String(n.text).replace(/\n+/g, ' ')}`).join('\n');
    return {
      kind: 'work',
      id,
      record: d,
      head: '',
      sections: [
        ...sec('Brief', String(d.brief ?? '')),
        ...sec('Plan', String(d.plan ?? '')),
        ...sec('Next step', String(d.next ?? '')),
        ...sec('Deviations for the owner', lines('deviation')),
        ...sec('Reports', lines('report')),
        ...sec('Log', lines('log')),
        ...sec('Comments', commentLines),
      ],
      pending: [],
      evidence: (d.evidence ?? []).map((e: Evidence) => ({ ...e, links: [id] })),
    };
  }
  if (r.kind === 'decision') {
    return { kind: 'decision', id, record: d, head: String(d.context ?? ''), sections: [...sec('History', String(d.history ?? '')), ...sec('Comments', commentLines)], pending: [], evidence: [] };
  }
  return { kind: 'item', id, record: d, head: String(d.description ?? ''), sections: sec('Comments', commentLines), pending: [], evidence: [] };
};

/** One owner action. Throws ApiError with plain words on a refusal. */
export const postEdit = async (a: EditAction, evidence: readonly Evidence[] = []): Promise<EditResult & { ok: true }> => {
  if (snapshot) throw new ApiError('This page is a read-only snapshot.', 0);
  const done = await mutate(a, new Map(evidence.map((e) => [e.id, e])));
  const c = done.change;
  const change: Change = {
    n: c?.ownerN ?? 0,
    at: new Date().toISOString(),
    by: 'owner',
    action: a.action,
    target: 'id' in a ? a.id : (done.id ?? ''),
    summary: c?.summary ?? done.message ?? '',
    from: null,
    to: null,
    ...(c?.ownerN ? { undo: {} } : {}),
  };
  return { ok: true, change, ...(a.action === 'item.add' && done.id ? { created: done.id } : {}) };
};

export const uploadEvidence = async (file: Blob & { name?: string }, links: string[], title: string, option = '', name = ''): Promise<Evidence> => {
  if (snapshot) throw new ApiError('This page is a read-only snapshot.', 0);
  const r = await uploadFile(file, name || file.name || 'file', links, title, option);
  return { id: r.id, file: r.file, kind: r.kind as Evidence['kind'], title: r.title, links, added_by: 'owner', at: new Date().toISOString(), bytes: r.bytes };
};

/** The old rescan button: read the bug files now. */
export const postRescan = async (): Promise<void> => {
  if (snapshot) return;
  await syncNow();
};

export const fileUrl = (name: string): string => {
  const inlined = snapshot?.files[name];
  return inlined ?? `/files/${encodeURIComponent(name)}`;
};
export const fileAvailable = (name: string): boolean => (snapshot ? snapshot.files[name] !== undefined : true);

export { gql, newKey };
