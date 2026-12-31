// Round 4: the pictures of a bug (the design boards). "Pictures" first on the bug page, before and after side
// by side, "Add a picture" (pick a file or drop it in the box), the large view, and the amber "No picture" warning for an open bug
// about something on screen. A picture is evidence: adding one is not undone with Undo.
import { useEffect, useRef, useState } from 'react';
import type { Evidence } from '../../../src/lib/types.ts';
import { ApiError, fileUrl, readOnly } from '../api.ts';
import { uploadFile } from '../graph.ts';
import { shortDate } from '../attach.tsx';
import { Dlg } from '../r3ui.tsx';
import { useStore } from '../store.tsx';
import { parseHash } from '../hash.ts';
import { toJudgeList } from '../derive.ts';
import type { StateResponse } from '../../../src/lib/types.ts';

export interface BugPic {
  id: string;
  file: string;
  title: string | null;
  role: string | null;
  at: string | null;
}

/** Areas that are not about something on screen (DESIGN 10, O11): a bug in these needs no picture. */
export const NOT_ON_SCREEN = ['e2e-real', 'test', 'testing', 'proof', 'release', 'scripts', 'stories', 'agent-access', 'agents', 'mcp'];
/**
 * D5: where the card of a bug shows its picture, said for the list the person is looking at. A bug card is in "To judge" (an open bug with no
 * severity yet) and in "All open"; a fixed bug has its card in the Archive. Never says "the list" when the list on screen does not hold it.
 */
export function cardWords(s: StateResponse | null, bugId: string, hash: string, status?: string): string {
  const r = parseHash(hash);
  const bug = s?.bugs.find((b) => b.id === bugId);
  const open = (bug?.status ?? status) === 'open';
  if (!s || (!bug && status === undefined)) return 'the bug card shows it where the bug is listed';
  if (!bug) return open ? 'the bug card shows it in All open' : 'the bug card in the Archive shows it';
  const judge = open && toJudgeList(s).some((b) => b.id === bugId);
  const tab = r.view === 'bugs' ? (r.q['tab'] ?? 'judge') : '';
  if ((tab === 'judge' && judge) || (tab === 'all' && open)) return 'the bug card in this list shows it';
  if (!open) return 'the bug card in the Archive shows it';
  return `the bug card shows it in All open${judge ? ' and To judge' : ''}, not in the list on screen`;
}

export const onScreen = (b: { kind: string; area: string }): boolean => b.kind === 'product' && !NOT_ON_SCREEN.includes(b.area);

const roleWord = (r: string | null): string => (r === 'before' ? 'Before the fix' : r === 'after' ? 'After the fix' : 'Picture');
const titleOf = (p: BugPic): string => p.title || p.file;

/** The pictures of a bug as the record read gives them (record.graphql `pictures`). */
export const picsOfRecord = (row: unknown): BugPic[] => {
  const raw = (row as { pictures?: unknown } | null)?.pictures;
  if (!Array.isArray(raw)) return [];
  return raw.map((p) => ({ id: String(p.id ?? ''), file: String(p.file ?? ''), title: p.title ? String(p.title) : null, role: p.role ? String(p.role) : null, at: p.at ? String(p.at) : null }));
};

function Figure({ p, by, onOpen }: { p: BugPic; by: string; onOpen: () => void }) {
  const [broken, setBroken] = useState(false);
  return (
    <figure className="pic">
      <button type="button" className="picb" aria-label={`${roleWord(p.role)}: ${titleOf(p)}. Open it large`} onClick={onOpen}>
        {broken ? <span className="muted" style={{ padding: 12, display: 'block' }}>File missing on this computer</span> : <img className="r4img" src={fileUrl(p.file)} alt={titleOf(p)} loading="lazy" onError={() => setBroken(true)} />}
      </button>
      <figcaption>
        <b>{roleWord(p.role)}</b> · {titleOf(p)}
        <br />
        <span className="muted">
          {by}
          {p.at ? `, ${shortDate(p.at)}` : ''}
        </span>
      </figcaption>
    </figure>
  );
}

export function PicturesSection({ bug, pictures, evidence, readonly }: { bug: { id: string; title: string; kind: string; area: string; status: string }; pictures: BugPic[]; evidence: Evidence[]; readonly?: boolean }) {
  const { ro } = useStore();
  const [adding, setAdding] = useState(false);
  const [big, setBig] = useState<string | null>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const by = (p: BugPic): string => (evidence.find((e) => e.id === p.id)?.added_by === 'owner' ? 'you' : 'agent');
  const before = pictures.filter((p) => p.role === 'before');
  const after = pictures.filter((p) => p.role === 'after');
  const rest = pictures.filter((p) => p.role !== 'before' && p.role !== 'after');
  const pair = before[0] && after[0];
  const need = onScreen(bug) && bug.status === 'open' && before.length === 0;
  const canAdd = !readonly && !readOnly && !ro;
  const fig = (p: BugPic) => <Figure key={p.id} p={p} by={by(p)} onOpen={() => setBig(p.id)} />;
  const add = (cls: string) => (
    <button ref={addBtn} type="button" className={`btn ${cls}`.trim()} onClick={() => setAdding(true)}>
      Add a picture
    </button>
  );
  return (
    <section className="r4 r4-sec" aria-labelledby="pic-h" data-r4="pictures">
      <div className="r4-ph">
        <h2 id="pic-h">
          Pictures{pictures.length > 0 && <span className="n">{pictures.length}</span>}
        </h2>
        {canAdd && !(need && pictures.length === 0) && add('small')}
      </div>
      {pair ? (
        <>
          <div className="pair">
            <div>{fig(before[0]!)}</div>
            <div>{fig(after[0]!)}</div>
          </div>
          {[...before.slice(1), ...after.slice(1), ...rest].length > 0 && <div className="pics rest">{[...before.slice(1), ...after.slice(1), ...rest].map(fig)}</div>}
        </>
      ) : pictures.length > 0 ? (
        <>
          <div className="pics">{pictures.map(fig)}</div>
          <p className="hint">{bug.status === 'fixed' ? 'There is no picture of it after the fix yet.' : 'It is not fixed, so there is no picture after the fix.'}</p>
        </>
      ) : need ? (
        <div className="callout warn nopic" role="status">
          <p>
            <b>No picture.</b> This bug is about something on screen, and nobody has added a picture of it. A picture shows you what to look at without opening the app.
          </p>
          {canAdd && add('primary')}
        </div>
      ) : (
        <p className="empty">No picture. {onScreen(bug) ? '' : 'This bug is not about something on screen, so none is needed. '}You can still add one.</p>
      )}
      {adding && <AddPictureDialog bug={bug} hasBefore={before.length > 0} hasAfter={after.length > 0} onClose={() => { setAdding(false); queueMicrotask(() => document.querySelector<HTMLElement>('[data-r4="pictures"] button.btn')?.focus()); }} />}
      {big && <LargePicture pictures={pictures} start={big} by={by} onClose={() => { setBig(null); queueMicrotask(() => document.querySelector<HTMLElement>(`[data-r4="pictures"] .picb`)?.focus()); }} />}
    </section>
  );
}

function AddPictureDialog({ bug, hasBefore, hasAfter, onClose }: { bug: { id: string; title: string; status?: string }; hasBefore: boolean; hasAfter: boolean; onClose: () => void }) {
  const { refresh, setStatus, state } = useStore();
  const [file, setFile] = useState<File | null>(null);
  const [role, setRole] = useState<string>(hasBefore && !hasAfter ? 'after' : 'before');
  const [title, setTitle] = useState('');
  const [err, setErr] = useState('');
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const roles: [string, string][] = [
    ['before', 'What I saw (before the fix)'],
    ['after', 'After the fix'],
    ['', 'Neither: another picture'],
  ];
  const pick = (f: File | null | undefined) => {
    if (!f) return;
    setFile(f);
    setErr('');
  };
  const submit = async () => {
    if (busy) return;
    if (!file) {
      setErr('Choose a picture first.');
      document.getElementById('picfile')?.focus();
      return;
    }
    if (!file.type.startsWith('image/')) {
      setErr('That file is not a picture. Choose an image file.');
      return;
    }
    if (readOnly) {
      setErr('This page is a read-only snapshot, so nothing can be added.');
      return;
    }
    setBusy(true);
    try {
      await uploadFile(file, file.name, [bug.id], title.trim(), '', role);
      await refresh();
      const name = title.trim() || file.name;
      setStatus({ lead: 'Picture added.', text: ` ${name} is on this bug${role === 'before' ? `, and ${cardWords(state, bug.id, location.hash, bug.status)}` : ''}. (A picture is evidence: it is not undone with Undo.)`, kind: 'ok', hist: true, seq: Date.now() });
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'The picture did not reach the tracker. Nothing was added.');
      setBusy(false);
    }
  };
  return (
    <Dlg
      title="Add a picture"
      cls="x-wide"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Adding...' : 'Add the picture'}
          </button>
        </>
      }
    >
      <div className="r4-dlg" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p className="sub">{bug.title}</p>
        <div
          className={`r4drop${over ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            pick(e.dataTransfer.files[0]);
          }}
        >
          <label className="lab" htmlFor="picfile">
            Choose a picture from your files
          </label>
          <input id="picfile" type="file" accept="image/*" className="field" onChange={(e) => pick(e.target.files?.[0])} />
          <p className="muted" style={{ marginTop: 6 }}>
            You can also drop a file anywhere in this box.
            {file && (
              <>
                {' '}
                <b>{file.name}</b> is chosen.
              </>
            )}
          </p>
        </div>
        <fieldset className="dests">
          <legend>What does it show?</legend>
          {roles.map(([k, l]) => (
            <label key={k || 'none'} className={`r4tg${role === k ? ' on' : ''}`}>
              <input type="radio" name="prole" checked={role === k} onChange={() => setRole(k)} />
              <span>{l}</span>
            </label>
          ))}
        </fieldset>
        <div>
          <label className="lab" htmlFor="ptitle">
            A short title
          </label>
          <input id="ptitle" className="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="for example: the list jumps down" autoComplete="off" />
        </div>
        {err && (
          <p className="r4err" role="alert">
            {err}
          </p>
        )}
      </div>
    </Dlg>
  );
}

function LargePicture({ pictures, start, by, onClose }: { pictures: BugPic[]; start: string; by: (p: BugPic) => string; onClose: () => void }) {
  const [k, setK] = useState(Math.max(0, pictures.findIndex((p) => p.id === start)));
  const [z, setZ] = useState<0 | 1 | 2>(0);
  const [nat, setNat] = useState(0);
  const p = pictures[k];
  useEffect(() => {
    setZ(0);
    setNat(0);
  }, [k]);
  if (!p) return null;
  const step = (d: number) => setK((x) => Math.min(pictures.length - 1, Math.max(0, x + d)));
  const zb = (v: 0 | 1 | 2, label: React.ReactNode) => (
    <button type="button" className="btn quiet" aria-pressed={z === v} onClick={() => setZ(v)}>
      {label}
    </button>
  );
  return (
    <Dlg
      title={`${roleWord(p.role)}: ${titleOf(p)}`}
      cls="x-wide"
      onClose={onClose}
      focus=".bigpic"
      footer={
        <>
          <span className="r4-dlg" style={{ display: 'contents' }}>
          <span className="zbtns" role="group" aria-label="Size">
            {zb(0, 'Fit')}
            {zb(
              1,
              <>
                1:1<span className="sr"> actual size</span>
              </>,
            )}
            {zb(
              2,
              <>
                2&times;<span className="sr"> twice the size</span>
              </>,
            )}
          </span>
          </span>
          {pictures.length > 1 && (
            <>
              <button type="button" className="btn quiet" disabled={k === 0} onClick={() => step(-1)}>
                Previous picture
              </button>
              <button type="button" className="btn quiet" disabled={k === pictures.length - 1} onClick={() => step(1)}>
                Next picture
              </button>
            </>
          )}
          <button type="button" className="btn primary" aria-label="Close the picture" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className="r4-dlg">
        <div className="bigpic" tabIndex={0} role="group" aria-label={`Picture ${k + 1} of ${pictures.length}. Scroll to move; pinch to zoom on a touch screen.`}>
          <img
            className={z === 0 ? 'fit' : ''}
            src={fileUrl(p.file)}
            alt={titleOf(p)}
            style={z !== 0 && nat ? { width: nat * z, maxWidth: 'none', height: 'auto' } : undefined}
            onLoad={(e) => setNat(e.currentTarget.naturalWidth)}
          />
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          {by(p)}
          {p.at ? `, ${shortDate(p.at)}` : ''} · picture {k + 1} of {pictures.length}
        </p>
      </div>
    </Dlg>
  );
}
