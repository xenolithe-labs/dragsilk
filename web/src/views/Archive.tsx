// The Archive: what has left the working lists, nothing deleted (the design boards).
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ArchiveRow } from '../../../src/lib/types.ts';
import { goReplace, hashOf, stableHash, useRoute } from '../hash.ts';
import { useUndo } from '../Shell.tsx';
import { useStore } from '../store.tsx';
import { PendingChip, plural } from '../ui.tsx';
import { shortDate } from '../attach.tsx';
import { usePhone } from '../phone.tsx';

const KIND_W: Record<ArchiveRow['kind'], string> = { decision: 'Decision', item: 'Item', bug: 'Bug', work: 'Work', release: 'Release' };
const PAGE = 50;
/** The default filter and the pills: Bugs and Releases are their own pills (a few hundred bugs would bury the rest). */
const PILLS: { k: string; l: string; kinds: ArchiveRow['kind'][] }[] = [
  { k: 'dec-item-work', l: 'Decisions, items, work', kinds: ['decision', 'item', 'work'] },
  { k: 'decision', l: 'Decisions', kinds: ['decision'] },
  { k: 'item', l: 'Items', kinds: ['item'] },
  { k: 'work', l: 'Work', kinds: ['work'] },
  { k: 'bug', l: 'Bugs', kinds: ['bug'] },
  { k: 'release', l: 'Releases', kinds: ['release'] },
  { k: 'all', l: 'All', kinds: ['decision', 'item', 'work', 'bug', 'release'] },
];

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function Hl({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const parts = text.split(new RegExp(`(${esc(q)})`, 'ig'));
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>{i % 2 === 1 ? <mark>{p}</mark> : p}</Fragment>
      ))}
    </>
  );
}

/** The words of a bug id without its date: BUG-20261224-the-edge-names-of-a-selected becomes "the edge names of a selected". */
const bugWords = (id: string): string => id.replace(/^BUG-\d{8}-?/, '').replace(/-/g, ' ');
/** Release ids and decision/item ids are short; a bug's id shows its words. */
const idShown = (r: ArchiveRow): string => (r.kind === 'bug' ? bugWords(r.id) : r.id);

export function Archive() {
  const { state: s, busy, edit, ro } = useStore();
  const route = useRoute();
  const { undoOne } = useUndo();
  const phone = usePhone();
  const [shown, setShown] = useState(PAGE);
  const [ghost, setGhost] = useState<Record<string, { row: ArchiveRow; n: number }>>({});
  const q = route.q['q'] ?? '';
  const kind = route.q['kind'] ?? 'dec-item-work';
  const sort = route.q['sort'] ?? 'new';
  const search = useRef<HTMLInputElement>(null);
  const set = (patch: Record<string, string>) => goReplace('archive', '', { q, kind, sort, ...patch });

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === '/' && !(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const base = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (s?.archive ?? []).filter((r) => !t || `${r.title} ${r.id} ${bugWords(r.id)}`.toLowerCase().includes(t));
  }, [s?.archive, q]);
  const all = s?.archive ?? [];
  // a row just restored is still shown (with Undo), so it is counted: the chips, the rows and the footer are one number
  const ghosts = Object.values(ghost)
    .map((g) => g.row)
    .filter((g) => !base.some((r) => r.id === g.id) && (!q.trim() || `${g.title} ${g.id} ${bugWords(g.id)}`.toLowerCase().includes(q.trim().toLowerCase())));
  const counts = (kinds: ArchiveRow['kind'][]): number => base.filter((r) => kinds.includes(r.kind)).length + ghosts.filter((g) => kinds.includes(g.kind)).length;
  const pill = PILLS.find((p) => p.k === kind) ?? PILLS[0]!;
  const rows = useMemo(() => {
    const list = base.filter((r) => pill.kinds.includes(r.kind));
    const by = (a: ArchiveRow, b: ArchiveRow) => (b.at || '').localeCompare(a.at || '') || b.id.localeCompare(a.id);
    const kindOrder = (r: ArchiveRow): string => KIND_W[r.kind];
    const out = [...list].sort(sort === 'old' ? (a, b) => by(b, a) : sort === 'kind' ? (a, b) => kindOrder(a).localeCompare(kindOrder(b)) || by(a, b) : by);
    // a row just restored stays in place until the view is left
    const gs = Object.values(ghost).map((g) => g.row).filter((g) => !out.some((r) => r.id === g.id) && pill.kinds.includes(g.kind));
    return [...gs, ...out];
  }, [base, pill, sort, ghost]);
  if (!s) return null;

  const restore = async (r: ArchiveRow) => {
    const res = await edit({ action: 'restore', id: r.id });
    if (res) setGhost((g) => ({ ...g, [r.id]: { row: r, n: res.change.n } }));
  };
  const total = all.length;
  const page = rows.slice(0, shown);
  return (
    <div className="ar">
      <div className="ar-top">
        <div className="r1">
          <h1 className="h1 ls-h">Archive</h1>
          <span className="muted small-t">
            Out of the working lists, nothing deleted. {total} records. Read only, except comments.
          </span>
        </div>
        <div className="fbar">
          <label className="sr" htmlFor="arq">
            Search titles and ids
          </label>
          <input id="arq" ref={search} className="field search" type="search" placeholder="Search titles and ids ( / )" value={q} onChange={(e) => (setShown(PAGE), set({ q: e.target.value }))} />
          <label className="sr" htmlFor="aro">
            Sort
          </label>
          <select id="aro" className="field" value={sort} onChange={(e) => set({ sort: e.target.value })}>
            <option value="new">Newest first</option>
            <option value="old">Oldest first</option>
            <option value="kind">Kind</option>
          </select>
        </div>
        <div className="fbar" role="group" aria-label="Kind">
          {PILLS.map((p) => (
            <button key={p.k} className="pill" type="button" aria-pressed={p.k === pill.k} onClick={() => (setShown(PAGE), set({ kind: p.k }))}>
              {p.l} <b>{counts(p.kinds)}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="ar-list" role="list" aria-label="Archived records">
        <div className="ar-h" aria-hidden="true">
          <span>Kind</span>
          <span>Id</span>
          <span>Title</span>
          <span>Why it is here</span>
          <span />
        </div>
        {page.map((r) => {
          const g = ghost[r.id];
          return (
            <div className={`ar-r${g ? ' rest' : ''}`} role="listitem" key={`${r.kind}-${r.id}`} data-at={r.at}>
              <span className="k">
                <span className="itype">{KIND_W[r.kind]}</span>
              </span>
              <span className="id" title={r.id} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <Hl text={idShown(r)} q={q.trim()} />
              </span>
              <span className="t">
                <a href={stableHash(r.id)}>
                  <Hl text={r.title || r.id} q={q.trim()} />
                </a>
                <span className="m">
                  {r.kind === 'bug' && (
                    <>
                      <span className="mono">
                        <Hl text={r.id} q={q.trim()} />
                      </span>{' '}
                      ·{' '}
                    </>
                  )}
                  {r.meta}
                </span>
                {phone && r.kind === 'bug' && <span className="m">A bug comes back when its status changes in the bug log.</span>}
              </span>
              <span className="why">
                {r.why}
                {r.at ? (
                  <>
                    {' · '}
                    <span className="nobreak">{shortDate(r.at)}</span>
                  </>
                ) : null}
              </span>
              <span className="act">
                {g ? (
                  <>
                    <PendingChip text="restored, not yet picked up" />{' '}
                    {!ro && (
                      <button className="lnk" type="button" onClick={() => void undoOne(g.n)}>
                        Undo
                      </button>
                    )}
                  </>
                ) : r.restorable && !ro ? (
                  <button className="btn small" type="button" disabled={busy > 0} aria-label={`Restore ${r.title || r.id}`} onClick={() => void restore(r)}>
                    Restore
                  </button>
                ) : null}
              </span>
            </div>
          );
        })}
        {rows.length === 0 && (
          <div className="ar-foot">
            {q ? (
              <>Nothing archived matches "{q}". Clear the search or choose All.</>
            ) : (
              <>Nothing is archived here yet. Done items and work, answered decisions whose answer is picked up, fixed bugs and released releases appear here.</>
            )}
          </div>
        )}
        {rows.length > 0 && (
          <div className="ar-foot">
            {q ? `${rows.length} found for "${q}"` : `Showing ${Math.min(shown, rows.length)} of ${rows.length}`}
            {rows.length > shown && (
              <>
                {' '}
                <button className="lnk" type="button" onClick={() => setShown(shown + PAGE)}>
                  Show {Math.min(PAGE, rows.length - shown)} more
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** "N done items are in the archive: Show them": the closing line under a working list. */
export function ArchiveTail({ parts, kind }: { parts: { n: number; what: string }[]; kind: string }) {
  const list = parts.filter((p) => p.n > 0);
  if (list.length === 0) return null;
  return (
    <div className="tail" role="note">
      <span>
        {list.map((p, i) => (
          <Fragment key={p.what}>
            {i > 0 && (i === list.length - 1 ? ' and ' : ', ')}
            <b>{p.n}</b> {p.what}
          </Fragment>
        ))}{' '}
        {list.reduce((a, p) => a + p.n, 0) === 1 ? 'is' : 'are'} in the archive.
      </span>
      <a className="lnk" href={hashOf('archive', '', { kind })}>
        Show them in the Archive
      </a>
    </div>
  );
}

export { plural };
