// Attachments on every record: the block (thumbnails, add by picker, drop and paste), the large view, and "Change where this
// belongs". One component set for items, work, bugs, decisions and releases (the design boards).
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Evidence, StateResponse } from '../../src/lib/types.ts';
import { ApiError, fileAvailable, fileUrl, readOnly, uploadEvidence } from './api.ts';
import { fullLink, hashOf, stableHash, withQuery, type Route } from './hash.ts';
import { useStore } from './store.tsx';
import { copyText, fmtLocal, focusEl, scrollWithin } from './util.ts';
import { Glyph, Kbd, PendingChip, plural } from './ui.tsx';
import { TextFile } from './textfile.tsx';
import { NO_REACH, useWritable, usePhone, useCoarse } from './phone.tsx';

/** The limit of one file (the phone design). */
export const MAX_FILE = 200 * 1024 * 1024;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getDate()} ${MON[d.getMonth()]}`;
}
const KIND_WORD: Record<string, string> = { picture: 'Picture', video: 'Video', report: 'Report', other: 'File' };
const who = (e: Evidence): string => (e.added_by === 'owner' ? 'you' : 'an agent');
const ext = (f: string): string => (f.split('.').pop() ?? '').toUpperCase();
const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};
const textual = (f: string): boolean => /\.(txt|md|log|csv|json)$/i.test(f);
const kb = (n: number): string => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Width of the page container, for the few layouts that change by script (the flip compare at 480). */
export function useWidth(): number {
  const [w, setW] = useState(() => document.querySelector('.wrap')?.clientWidth ?? 1200);
  useEffect(() => {
    const el = document.querySelector('.wrap');
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return w;
}

/** The records an evidence file can belong to, for the "Link" search: id, title and what it is. */
export interface Target {
  id: string;
  title: string;
  kind: string;
  /** Option picture of a decision: the option key. */
  option?: string;
}
export function targetsOf(s: StateResponse): Target[] {
  const out: Target[] = [];
  for (const i of s.items) out.push({ id: i.id, title: i.title, kind: 'item' });
  for (const w of s.work) out.push({ id: w.id, title: w.title, kind: 'work' });
  for (const b of s.bugs) out.push({ id: b.id, title: b.title, kind: 'bug' });
  for (const d of s.decisions) {
    out.push({ id: d.id, title: d.title, kind: 'decision' });
    for (const o of d.options) out.push({ id: `${d.id}/${o.key}`, title: `${d.title}: option ${o.key}, ${o.text}`, kind: 'option', option: o.key });
  }
  return out;
}
export const titleOfId = (s: StateResponse, id: string): string => targetsOf(s).find((t) => t.id === id)?.title ?? '';

/** Everything an evidence file shows, as ids: its links, and `W140/e` for each option picture. */
export const shownIds = (e: Evidence): string[] => [...new Set([...e.links, ...(e.options ?? []).map((o) => `${o.decision}/${o.option}`)])];

/* ───────────────────────── one tile ───────────────────────── */

export function Tile({ e, href, current, miss: missProp, onOpen }: { e: Evidence; href: string; current?: boolean; miss?: boolean; onOpen?: () => void }) {
  const { state: s } = useStore();
  const [broken, setBroken] = useState(false);
  const gone = missProp || broken || !fileAvailable(e.file);
  const mine = s?.pending.some((c) => c.target === e.id) ?? false;
  let im: ReactNode;
  if (gone) im = <span className="im miss">File missing on this computer</span>;
  else if (e.kind === 'picture')
    im = (
      <span className="im">
        <img src={fileUrl(e.file)} alt="" loading="lazy" onError={() => setBroken(true)} />
      </span>
    );
  else if (e.kind === 'video')
    im = (
      <span className="im vid">
        <video src={`${fileUrl(e.file)}#t=0.1`} preload="metadata" muted playsInline tabIndex={-1} onError={() => setBroken(true)} />
        <i className="play" aria-hidden="true" />
      </span>
    );
  else
    im = (
      <span className="im rep">
        <i className="doc" aria-hidden="true" />
        <span className="ext">{ext(e.file)}</span>
      </span>
    );
  const meta = `${e.kind === 'report' || e.kind === 'other' ? `${kb(e.bytes)} · ` : ''}${e.kind} · ${who(e)} · ${shortDate(e.at)}`;
  return (
    <li>
      <a className="tile at" href={href} data-ev={e.id} aria-current={current ? true : undefined} aria-label={`${e.title || e.file}, ${KIND_WORD[e.kind] ?? e.kind}${gone ? ', file missing' : ''}`} onClick={onOpen}>
        {im}
        <span className="nm" title={e.title || e.file}>
          {e.title || e.file}
        </span>
        <span className="mt">{meta}</span>
        {mine && (
          <span className="mine">
            <Glyph k="clock" />
            <span>not yet picked up</span>
          </span>
        )}
      </a>
    </li>
  );
}

/* ───────────────────────── adding: picker, drop, paste ───────────────────────── */

interface Staged {
  key: number;
  file: Blob;
  name: string;
  title: string;
  kind: 'picture' | 'video' | 'report';
  how: 'chosen' | 'dropped' | 'pasted';
  /** Decision hosts: an option key, or '' for the whole question. */
  option: string;
  url: string;
  /** Phone: sending, or failed with the words the server gave. */
  state?: 'sending' | 'failed';
  err?: string;
}
const kindOfFile = (f: Blob & { name?: string }): Staged['kind'] => (f.type.startsWith('image/') ? 'picture' : f.type.startsWith('video/') ? 'video' : 'report');
const stamp = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getDate()} ${MON[d.getMonth()]} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export interface AttachApi {
  /** Open the file picker for an option of a decision ('' = the whole question). */
  pick: (option: string) => void;
}

export interface AttachProps {
  /** The record the files belong to (an item id, a work slug, a bug id, a decision id). */
  hostId: string;
  /** What the "to add" list calls it: "I-020", "W140". */
  hostLabel: string;
  list: Evidence[];
  /** Archived records: no buttons, no adding (comments stay). */
  readonly?: boolean;
  heading?: string;
  /** Where each tile opens large (the page's own address with the picture in the query). */
  hrefFor: (e: Evidence) => string;
  idp: string;
  /** Decisions: the options, and which one a paste or drop goes to ('' = the whole question). */
  options?: { key: string; text: string }[];
  optionNow?: () => string;
  /** This block answers V and Ctrl+V (one per page). */
  keys?: boolean;
  apiRef?: RefObject<AttachApi | null>;
  intro?: ReactNode;
  /** Nothing attached yet: the card is one row, "none yet" and the button; the help words show only while a control of the card has focus (review M3). */
  quietEmpty?: boolean;
  children?: ReactNode;
  onOpenTile?: (e: Evidence) => void;
}

export function Attachments(p: AttachProps) {
  const { refresh, setError, busy, ro } = useStore();
  const [staged, setStaged] = useState<Staged[]>([]);
  const [mode, setMode] = useState<'idle' | 'paste'>('idle');
  const [over, setOver] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const pickFor = useRef('');
  const key = useRef(0);
  const pz = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const coarse = useCoarse();
  const coarseRef = useRef(coarse);
  coarseRef.current = coarse;
  const { blocked: offline } = useWritable();
  // Files for one option of a decision are listed inside that option's card (a slot the card keeps), not at the top of the page.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const slotKey = staged.length > 0 && staged.every((x) => x.option === staged[0]!.option) ? staged[0]!.option : '';
  useLayoutEffect(() => {
    setSlot(slotKey ? document.querySelector<HTMLElement>(`[data-stage-slot="${p.idp}-${CSS.escape(slotKey)}"]`) : null);
  }, [slotKey, p.idp, staged.length]);
  const [progress, setProgress] = useState<{ at: number; of: number } | null>(null);
  const missing = useMissing(p.list);
  const readonlyBlock = !!p.readonly || ro || readOnly;
  const n = p.list.length;

  const stage = useCallback(
    (files: (Blob & { name?: string })[], how: Staged['how'], option: string) => {
      const add: Staged[] = [];
      for (const f of files) {
        if (!f || f.size === 0) continue;
        const kind = kindOfFile(f);
        const name = f.name && f.name !== 'image.png' ? f.name : how === 'pasted' ? `pasted-picture-${Date.now()}.${(f.type.split('/')[1] ?? 'png').replace(/[^a-z0-9]/gi, '')}` : (f.name ?? 'file');
        add.push({ key: ++key.current, file: f, name, title: how === 'pasted' ? `Pasted picture ${stamp()}` : name.replace(/\.[^.]+$/, '') || name, kind, how, option, url: kind === 'picture' ? URL.createObjectURL(f) : '' });
      }
      if (add.length === 0) return;
      setMode('idle');
      setNote('');
      setStaged((cur) => [...cur, ...add]);
      // On a touch screen the title is already filled in: focusing it would only raise the keyboard and move the page under the thumb.
      if (!coarseRef.current) window.setTimeout(() => document.querySelector<HTMLInputElement>(`#${CSS.escape(p.idp)}-t0`)?.focus({ preventScroll: false }), 30);
      else window.setTimeout(() => scrollWithin(document.querySelector<HTMLElement>('form[aria-label="Files to add"]'), 'start', 60), 60);
    },
    [p.idp],
  );
  useEffect(() => () => staged.forEach((x) => x.url && URL.revokeObjectURL(x.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (p.apiRef) p.apiRef.current = { pick: (opt) => ((pickFor.current = opt), fileRef.current?.click()) };
  });

  const pasteNow = useCallback(async () => {
    // V or the button: the picture on the clipboard if the browser lets us read it, else wait for Ctrl+V / Cmd+V.
    try {
      const items = await navigator.clipboard.read();
      const files: Blob[] = [];
      for (const it of items) {
        const type = it.types.find((t) => t.startsWith('image/'));
        if (type) files.push(await it.getType(type));
      }
      if (files.length) return stage(files, 'pasted', p.optionNow?.() ?? '');
    } catch {
      /* not allowed or nothing there: ask for the keys */
    }
    setMode('paste');
    window.setTimeout(() => pz.current?.focus(), 30);
  }, [stage, p.optionNow]);

  // The page-wide keys of the block that owns them: V, Esc, and the paste event itself.
  useEffect(() => {
    if (!p.keys || readonlyBlock) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape' && mode === 'paste') {
        setMode('idle');
        return;
      }
      if ((e.key === 'v' || e.key === 'V') && !typing(e.target)) {
        e.preventDefault();
        void pasteNow();
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      const inField = typing(e.target) && (e.target as HTMLElement).id !== undefined && !(e.target as HTMLElement).closest('.pz');
      if (inField && files.length === 0) return;
      if (typing(e.target) && !(e.target as HTMLElement).closest('.att')) return;
      if (files.length) {
        e.preventDefault();
        stage(files, 'pasted', p.optionNow?.() ?? '');
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('paste', onPaste);
    };
  }, [p.keys, readonlyBlock, mode, pasteNow, stage, p.optionNow]);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (readonlyBlock) return;
    stage([...e.dataTransfer.files], 'dropped', p.optionNow?.() ?? '');
  };

  /** Phone: each file on its own, so one that fails stays in the list with "Try again" and the others go on. */
  const addPhone = async (only?: Staged) => {
    const todo = (only ? [only] : staged).filter((x) => x.file.size <= MAX_FILE);
    if (todo.length === 0) return;
    setSaving(true);
    setNote('');
    let at = 0;
    for (const x of todo) {
      at++;
      setProgress({ at, of: todo.length });
      setStaged((c) => c.map((y) => (y.key === x.key ? { ...y, state: 'sending' } : y)));
      try {
        await uploadEvidence(x.file, [p.hostId], x.title.trim(), x.option, x.name);
        if (x.url) URL.revokeObjectURL(x.url);
        setStaged((c) => c.filter((y) => y.key !== x.key));
      } catch (e) {
        setStaged((c) => c.map((y) => (y.key === x.key ? { ...y, state: 'failed', err: e instanceof ApiError ? e.message : 'The file did not reach the tracker.' } : y)));
      }
    }
    setProgress(null);
    setSaving(false);
    await refresh();
  };

  const add = async () => {
    if (phone) return addPhone();
    setSaving(true);
    setNote('');
    let done = 0;
    const left = [...staged];
    try {
      for (const x of staged) {
        await uploadEvidence(x.file, [p.hostId], x.title.trim(), x.option, x.name);
        done++;
        left.shift();
        if (x.url) URL.revokeObjectURL(x.url);
      }
    } catch (e) {
      setNote(`${done ? `${plural(done, 'file')} added, then it stopped: ` : 'Nothing was added: '}${e instanceof ApiError ? e.message : 'the upload failed.'}`);
    } finally {
      setStaged(left);
      setSaving(false);
      await refresh();
      if (done && left.length === 0) setError('');
    }
  };

  const target = (x: Staged): string => (p.options ? (x.option ? `${p.hostLabel}, option ${x.option}` : `${p.hostLabel}, the whole question`) : p.hostLabel);
  const stagedForm = staged.length === 0 ? null : (
              <form
                className="staged"
                aria-label="Files to add"
                onSubmit={(e) => {
                  e.preventDefault();
                  void add();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setStaged([]);
                  }
                }}
              >
                <div className="staged-h">
                  <b>
                    {staged.length} to add, adding to {target(staged[0]!)}
                  </b>
                  <span className="muted">Nothing is saved until you press Add.</span>
                  {phone && progress && (
                    <span className="sending" role="status">
                      Sending {progress.at} of {progress.of}. Keep this screen open.
                    </span>
                  )}
                </div>
                {staged.map((x, i) => (
                  <div className="stg" key={x.key}>
                    <div className="stg-p">
                      {x.kind === 'picture' ? (
                        <img className="stg-img" src={x.url} alt="" />
                      ) : (
                        <span className="im rep">
                          <i className="doc" aria-hidden="true" />
                          <span className="ext">{ext(x.name)}</span>
                        </span>
                      )}
                    </div>
                    <div className="stg-f">
                      {phone && x.file.size > MAX_FILE && (
                        <p className="stg-big" role="alert">
                          <b>Too big.</b> {kb(x.file.size)}; the limit is 200 MB a file.
                        </p>
                      )}
                      {phone && x.state === 'failed' && (
                        <p className="stg-fail" role="alert">
                          <b>Not added.</b> {x.err}
                        </p>
                      )}
                      <label className="lbl" htmlFor={`${p.idp}-t${i}`}>
                        Title
                      </label>
                      <input id={`${p.idp}-t${i}`} className="field" value={x.title} onChange={(e) => setStaged((c) => c.map((y) => (y.key === x.key ? { ...y, title: e.target.value } : y)))} />
                      <span className="stg-m">
                        {x.name} · {kb(x.file.size)} · {x.how}
                      </span>
                      {phone && !p.options && (
                        <>
                          <span className="lbl">Belongs to</span>
                          <span className="stg-b">{p.hostLabel}</span>
                        </>
                      )}
                      {p.options && (
                        <>
                          <label className="lbl" htmlFor={`${p.idp}-o${i}`}>
                            Belongs to
                          </label>
                          <select id={`${p.idp}-o${i}`} className="field" value={x.option} onChange={(e) => setStaged((c) => c.map((y) => (y.key === x.key ? { ...y, option: e.target.value } : y)))}>
                            <option value="">The whole question</option>
                            {p.options.map((o) => (
                              <option key={o.key} value={o.key}>
                                Option {o.key}
                              </option>
                            ))}
                          </select>
                        </>
                      )}
                    </div>
                    <div className="stg-x">
                      {phone && x.state === 'failed' && (
                        <button className="btn small" type="button" disabled={saving || offline} onClick={() => void addPhone(x)}>
                          Try again
                        </button>
                      )}
                      {phone && x.file.size > MAX_FILE && (
                        <button
                          className="btn small"
                          type="button"
                          onClick={() => {
                            if (x.url) URL.revokeObjectURL(x.url);
                            setStaged((c) => c.filter((y) => y.key !== x.key));
                            pickFor.current = x.option;
                            fileRef.current?.click();
                          }}
                        >
                          Choose another
                        </button>
                      )}
                      <button
                        className="btn quiet small"
                        type="button"
                        disabled={x.state === 'sending'}
                        onClick={() => {
                          if (x.url) URL.revokeObjectURL(x.url);
                          setStaged((c) => c.filter((y) => y.key !== x.key));
                        }}
                      >
                        Leave out
                      </button>
                    </div>
                  </div>
                ))}
                <div className="staged-a">
                  <button className="btn primary" type="submit" disabled={saving || (phone && offline) || staged.some((x) => !x.title.trim()) || (phone && staged.every((x) => x.file.size > MAX_FILE))}>
                    {saving ? 'Adding…' : `Add ${staged.length === 1 ? '1 file' : `${staged.length} files`}`}
                  </button>
                  {phone && offline && <span className="muted">{NO_REACH}</span>}
                  <button className="btn" type="button" disabled={saving} onClick={() => setStaged([])}>
                    Cancel
                  </button>
                </div>
              </form>
  );
  const heading = p.heading ?? 'Attachments';
  return (
    <section
      className={`att${over ? ' att-on' : ''}${p.quietEmpty && n === 0 && staged.length === 0 ? ' att-quiet' : ''}`}
      aria-labelledby={`${p.idp}-h`}
      onDragOver={(e) => {
        if (readonlyBlock) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
    >
      <div className="att-h">
        <h2 className="ph" id={`${p.idp}-h`} tabIndex={-1}>
          {heading}
        </h2>
        <span className="n">{n ? n : 'none yet'}</span>
        <span className="sp" />
        {!readonlyBlock && (
          <>
            <button
              className="btn small"
              type="button"
              disabled={busy > 0 || saving || (phone && offline)}
              onClick={() => {
                pickFor.current = p.optionNow?.() ?? '';
                fileRef.current?.click();
              }}
            >
              {phone ? 'Add a picture or video' : 'Choose files…'}
            </button>
            {!phone && (
              <button className="btn small" type="button" disabled={busy > 0 || saving} onClick={() => void pasteNow()}>
                Paste a picture{p.keys ? ' (V)' : ''}
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              multiple
              {...(phone ? { accept: 'image/*,video/*' } : {})}
              className="sr"
              tabIndex={-1}
              aria-label={`Choose files for ${p.hostLabel}`}
              data-attach-input={p.idp}
              onChange={(e) => {
                stage([...(e.target.files ?? [])], 'chosen', pickFor.current);
                e.target.value = '';
              }}
            />
          </>
        )}
      </div>
      <div className="att-b">
        {over ? (
          <div className="att-drop" role="status">
            <b>Drop to add to {p.hostLabel}</b>
            <span>{plural(n, 'attachment')} stay where they are. You can give each one a title next.</span>
          </div>
        ) : (
          <>
            {mode === 'paste' && !readonlyBlock && (
              <div className="att-paste">
                <div className="pz" tabIndex={0} role="group" aria-label="Paste a picture" ref={pz}>
                  <b>
                    Press <Kbd k="Ctrl" /> <Kbd k="V" /> now
                  </b>{' '}
                  <span className="muted">
                    (<Kbd k="Cmd" /> <Kbd k="V" /> on a Mac) to paste the picture from the clipboard.
                  </span>
                </div>
                <button className="btn small quiet" type="button" onClick={() => setMode('idle')}>
                  Cancel <Kbd k="Esc" />
                </button>
              </div>
            )}
            {staged.length > 0 && !slot && stagedForm}
            {note && (
              <div className="att-err" role="alert">
                <Glyph k="fail" />
                <span>{note}</span>
              </div>
            )}
            {n === 0 && staged.length === 0 && mode !== 'paste' && (
              <div className="att-e">
                {readonlyBlock ? (
                  <p>No attachments.</p>
                ) : (
                  <>
                    <p>
                      <b>No attachments yet.</b> {p.intro ?? <>Pictures, videos and reports for {p.hostLabel}: designs to look at ahead of time, screenshots, recordings.</>}
                    </p>
                    {!coarse && (
                      <p className="muted">
                        Drop files here, choose them, or paste a picture. <Kbd k="Ctrl" /> <Kbd k="V" /> (<Kbd k="Cmd" /> <Kbd k="V" /> on a Mac) pastes{p.keys ? ' while no text field has focus' : ''}.
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
            {n > 0 && (
              <ul className="tg at-g">
                {p.list.map((e) => (
                  <Tile key={e.id} e={e} href={p.hrefFor(e)} miss={missing.has(e.id)} {...(p.onOpenTile ? { onOpen: () => p.onOpenTile!(e) } : {})} />
                ))}
              </ul>
            )}
            {p.children}
          </>
        )}
      </div>
      {slot && staged.length > 0 && createPortal(stagedForm, slot)}
    </section>
  );
}

/** HEAD each evidence file once, so a file that was moved or cleared says so. */
export function useMissing(list: Evidence[]): Set<string> {
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const key = list.map((e) => e.file).join('|');
  useEffect(() => {
    if (readOnly) return;
    let dead = false;
    void Promise.all(
      list.map(async (e) => {
        try {
          const r = await fetch(fileUrl(e.file), { method: 'HEAD' });
          return r.ok ? null : e.id;
        } catch {
          return null;
        }
      }),
    ).then((ids) => {
      if (!dead) setMissing(new Set(ids.filter((x): x is string => !!x)));
    });
    return () => {
      dead = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return missing;
}

/* ───────────────────────── a picture opened large (a state of the page it was opened in) ───────────────────────── */

export function LargeView({ route, list, current, hostId, hostLabel, backLabel, readonly, onClose }: { route: Route; list: Evidence[]; current: string; hostId: string; hostLabel: string; backLabel: string; readonly?: boolean; onClose: () => void }) {
  const { state: s, edit, busy, ro } = useStore();
  const e = list.find((x) => x.id === current);
  const i = e ? list.findIndex((x) => x.id === e.id) : -1;
  const [rename, setRename] = useState(false);
  const [title, setTitle] = useState(e?.title ?? '');
  const [where, setWhere] = useState(false);
  const [place, setPlace] = useState<'' | 'move' | 'also'>('');
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const h1 = useRef<HTMLHeadingElement>(null);
  const phone = usePhone();
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);
  const gone = !e || !fileAvailable(e.file);
  const locked = readonly || ro || readOnly;
  useEffect(() => {
    setTitle(e?.title ?? '');
    setRename(false);
    setWhere(false);
    setPlace('');
    setCopied(false);
    setFull(false);
    h1.current?.focus({ preventScroll: true });
  }, [e?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setText(null);
    if (!e || e.kind === 'picture' || e.kind === 'video' || !textual(e.file) || gone) return;
    let dead = false;
    fetch(fileUrl(e.file))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('x'))))
      .then((t) => !dead && setText(t.length > 200_000 ? `${t.slice(0, 200_000)}\n... (cut: open the file to read the rest)` : t))
      .catch(() => !dead && setText(null));
    return () => {
      dead = true;
    };
  }, [e?.id, e?.file]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = useCallback(
    (d: number) => {
      const n = list[i + d];
      if (n) location.replace(withQuery(route, { large: n.id }));
    },
    [list, i, route],
  );
  useEffect(() => {
    const on = (ev: KeyboardEvent) => {
      if (typing(ev.target)) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      } else if (ev.key === 'ArrowLeft') step(-1);
      else if (ev.key === 'ArrowRight') step(1);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [step, onClose]);
  if (!e || !s) {
    // The file may have left this record on purpose (moved, taken off): say where it is now instead of a dead end.
    const gone = s?.evidence.find((x) => x.id === current);
    const nowOn = gone ? shownIds(gone) : [];
    return (
      <div className="lg">
        {gone ? (
          <p className="empty" role="status">
            <b>The file {gone.title || gone.file} is not on {hostLabel} any more.</b>{' '}
            {nowOn.length > 0 ? (
              <>
                It is on{' '}
                {nowOn.map((id, k) => (
                  <span key={id}>
                    {k > 0 && ' and '}
                    <a href={stableHash(id)}>{id.includes('/') ? `${id.split('/')[0]}, option ${id.split('/')[1]}` : titleOfId(s!, id) || id}</a>
                  </span>
                ))}
                .
              </>
            ) : (
              <>It is on no record now. It stays in Evidence: <a href={stableHash(gone.id)}>open it there</a>.</>
            )}
          </p>
        ) : (
          <p className="empty">This file is not attached to {hostLabel} any more.</p>
        )}
        <button className="btn" type="button" onClick={onClose}>
          Back to {backLabel}
        </button>
      </div>
    );
  }
  const optsHere = (e.options ?? []).filter((o) => o.decision === hostId).map((o) => o.option);
  const remove = async () => {
    const links = e.links.filter((l) => l !== hostId);
    const options = (e.options ?? []).filter((o) => o.decision !== hostId);
    if (await edit({ action: 'evidence.edit', id: e.id, links, options })) {
      // the file stays in Evidence; the picture leaves this record's list: go on to the neighbour, or back
      const next = list[i + 1] ?? list[i - 1];
      if (next && next.id !== e.id) location.replace(withQuery(route, { large: next.id }));
      else onClose();
    }
  };
  const saveTitle = async () => {
    if (title.trim() && title.trim() !== e.title && (await edit({ action: 'evidence.edit', id: e.id, title: title.trim() }))) setRename(false);
  };
  const link = fullLink(stableHash(e.id));
  return (
    <>
      <nav className="lg-bar" aria-label="Picture navigation">
        <button className="btn" type="button" onClick={onClose} data-large-back>
          {phone ? (
            'Close'
          ) : (
            <>
              &#8592; Back to {backLabel} <Kbd k="Esc" />
            </>
          )}
        </button>
        <h1 className="ttl" tabIndex={-1} ref={h1} title={e.title}>
          {e.title || e.file}
        </h1>
        {!locked && (
          <button className="btn" type="button" aria-expanded={rename} onClick={() => setRename((r) => !r)}>
            Rename
          </button>
        )}
        {!gone && (
          <a className="btn" href={fileUrl(e.file)} target="_blank" rel="noreferrer noopener">
            Open the file
          </a>
        )}
      </nav>
      <div className="lg">
        {rename && (
          <form
            className="lg-ren"
            onSubmit={(ev) => {
              ev.preventDefault();
              void saveTitle();
            }}
          >
            <label className="lbl" htmlFor="lg-rn">
              Title
            </label>
            <input id="lg-rn" className="field" value={title} onChange={(x) => setTitle(x.target.value)} autoFocus />
            <button className="btn primary" type="submit" disabled={busy > 0 || !title.trim() || title.trim() === e.title}>
              Save title
            </button>
            <button className="btn" type="button" onClick={() => setRename(false)}>
              Cancel
            </button>
          </form>
        )}
        <div
          className={`lg-pic${full ? ' full' : ''}`}
          {...(phone
            ? {
                // Pinch zoom is the browser's own (touch-action allows it); a swipe along the picture steps to the next one while the page is not zoomed.
                onPointerDown: (ev) => {
                  if (ev.pointerType !== 'touch') return;
                  swipe.current = swipe.current ? null : { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
                },
                onPointerUp: (ev) => {
                  const sw = swipe.current;
                  swipe.current = null;
                  if (!sw || sw.id !== ev.pointerId) return;
                  const dx = ev.clientX - sw.x;
                  const dy = ev.clientY - sw.y;
                  if ((window.visualViewport?.scale ?? 1) > 1.05) return;
                  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
                },
                onPointerCancel: () => {
                  swipe.current = null;
                },
              }
            : {})}
        >
          {gone ? (
            <p className="empty">
              <Glyph k="not-run" /> This file is not on disk. It may have been moved or cleared.
            </p>
          ) : e.kind === 'picture' ? (
            <img src={fileUrl(e.file)} alt={e.title || e.file} tabIndex={0} title={full ? 'Tap or click to fit the view' : 'Tap or click for full size'} onClick={() => setFull(!full)} onKeyDown={(k) => (k.key === 'Enter' || k.key === ' ') && (k.preventDefault(), setFull(!full))} />
          ) : e.kind === 'video' ? (
            <video src={fileUrl(e.file)} controls preload="metadata" />
          ) : text !== null ? (
            <TextFile file={e.file} text={text} />
          ) : (
            <p className="empty">This file opens in its own tab: use Open the file.</p>
          )}
        </div>
        <div className="lg-step">
          <button className="btn" type="button" disabled={i <= 0} aria-label="Previous picture" onClick={() => step(-1)}>
            Previous <Kbd k="←" />
          </button>
          <span>
            {KIND_WORD[e.kind] ?? 'File'} {i + 1} of {list.length} on {hostLabel}
          </span>
          <button className="btn" type="button" disabled={i >= list.length - 1} aria-label="Next picture" onClick={() => step(1)}>
            Next <Kbd k="→" />
          </button>
          <span className="sp" style={{ flex: 1 }} />
          {e.kind === 'picture' && !gone && (
            <button className="btn" type="button" aria-pressed={full} onClick={() => setFull(!full)}>
              {full ? 'Fit to the view' : 'Full size'}
            </button>
          )}
        </div>
        <dl className="lg-meta">
          <dt>Added</dt>
          <dd>
            {fmtLocal(e.at)}, by {who(e)} · <span className="mono">{e.id}</span> · {kb(e.bytes)}
          </dd>
          <dt>Belongs to</dt>
          <dd>
            {shownIds(e).length === 0 && <span className="muted">nothing yet</span>}
            {shownIds(e).map((id, k) => (
              <span key={id}>
                {k > 0 && ' · '}
                <a href={stableHash(id)}>{id.includes('/') ? `${id.split('/')[0]}, option ${id.split('/')[1]}` : id}</a>
              </span>
            ))}
          </dd>
          <dt>Link</dt>
          <dd>
            <span className="mono">{stableHash(e.id)}</span>{' '}
            <button
              className="lnk"
              type="button"
              onClick={() => void copyText(link).then(setCopied)}
            >
              Copy link
            </button>
            {copied && <span role="status"> Link copied</span>}
          </dd>
        </dl>
        {!locked && (
          <div className="btns lg-fix">
            <button className="btn" type="button" aria-expanded={place === 'move'} onClick={() => setPlace(place === 'move' ? '' : 'move')}>
              Move to another record
            </button>
            <button className="btn" type="button" aria-expanded={place === 'also'} onClick={() => setPlace(place === 'also' ? '' : 'also')}>
              Also show on another record
            </button>
            <button className="btn" type="button" disabled={busy > 0 || !(e.links.includes(hostId) || optsHere.length > 0)} onClick={() => void remove()}>
              Remove from this record
            </button>
            <button className="btn quiet" type="button" aria-expanded={where} onClick={() => setWhere((w) => !w)}>
              Change where this belongs
            </button>
            <span className="muted small-t">The file stays in Evidence; nothing is deleted.</span>
          </div>
        )}
        {place && !locked && <PlacePanel key={place} e={e} s={s} hostId={hostId} mode={place} onDone={onClose} />}
        {where && !locked && <BelongsEditor e={e} s={s} />}
      </div>
    </>
  );
}

/** "Move to another record" and "Also show on another record": choose the record by the same search, one save, the page goes back to the record. */
function PlacePanel({ e, s, hostId, mode, onDone }: { e: Evidence; s: StateResponse; hostId: string; mode: 'move' | 'also'; onDone: () => void }) {
  const { edit, busy } = useStore();
  const [q, setQ] = useState('');
  const id = useId();
  const all = useMemo(() => targetsOf(s), [s]);
  const have = new Set(shownIds(e));
  const label = mode === 'move' ? 'Move to another record' : 'Also show on another record';
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    return all.filter((x) => !have.has(x.id) && x.id !== hostId && `${x.id} ${x.title}`.toLowerCase().includes(t)).slice(0, 8);
  }, [q, all, e]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async (target: string) => {
    const mineHere = (x: string) => x === hostId || x.startsWith(`${hostId}/`);
    const ids = [...(mode === 'move' ? shownIds(e).filter((x) => !mineHere(x)) : shownIds(e)), target];
    const links = ids.filter((x) => !x.includes('/'));
    const options = ids.filter((x) => x.includes('/')).map((x) => ({ decision: x.split('/')[0]!, option: x.split('/')[1]! }));
    for (const o of options) if (!links.includes(o.decision)) links.push(o.decision);
    if (await edit({ action: 'evidence.edit', id: e.id, links, options })) onDone();
  };
  return (
    <div className="box belongs" role="group" aria-label={label}>
      <h2 className="ph">{label}</h2>
      <label className="lbl" htmlFor={`${id}q`}>
        Search ids and titles
      </label>
      <input id={`${id}q`} className="field" value={q} onChange={(x) => setQ(x.target.value)} placeholder="I-001, W1, BUG-…, a title…" autoFocus={!matchMedia('(pointer: coarse)').matches} />
      {q.trim() && matches.length === 0 && <p className="muted small-t">Nothing matches.</p>}
      {matches.length > 0 && (
        <ul className="belong-m" role="list">
          {matches.map((m) => (
            <li key={m.id}>
              <span className="mono">{m.id.length > 30 ? `${m.id.slice(0, 30)}…` : m.id}</span> <span className="muted">{m.kind === 'option' ? 'option' : m.kind}</span> {m.title}
              <button className="btn small" type="button" disabled={busy > 0} aria-label={`${mode === 'move' ? 'Move here' : 'Also show here'}: ${m.title}`} onClick={() => void go(m.id)}>
                {mode === 'move' ? 'Move here' : 'Also show here'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ───────────────────────── "Change where this belongs": add or remove records, change the option ───────────────────────── */

export function BelongsEditor({ e, s }: { e: Evidence; s: StateResponse }) {
  const { edit, busy } = useStore();
  const [q, setQ] = useState('');
  const id = useId();
  const all = useMemo(() => targetsOf(s), [s]);
  const have = new Set(shownIds(e));
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    return all.filter((x) => !have.has(x.id) && `${x.id} ${x.title}`.toLowerCase().includes(t)).slice(0, 8);
  }, [q, all, e]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (ids: string[]) => {
    const links = ids.filter((x) => !x.includes('/'));
    const options = ids.filter((x) => x.includes('/')).map((x) => ({ decision: x.split('/')[0]!, option: x.split('/')[1]! }));
    for (const o of options) if (!links.includes(o.decision)) links.push(o.decision);
    return edit({ action: 'evidence.edit', id: e.id, links, options });
  };
  const current = shownIds(e);
  return (
    <div className="box belongs" role="group" aria-label="Change where this belongs">
      <h2 className="ph">Where this file belongs now</h2>
      <ul className="belong-l">
        {current.length === 0 && <li className="muted">Nothing yet.</li>}
        {current.map((x) => (
          <li key={x}>
            <span className="mono">{x.includes('/') ? `${x.split('/')[0]}, option ${x.split('/')[1]}` : x}</span>
            <span className="muted"> {titleOfId(s, x) ? `· ${titleOfId(s, x)}` : ''}</span>
            <button
              className="btn quiet small"
              type="button"
              disabled={busy > 0}
              aria-label={`Remove from ${x}`}
              onClick={() => void save(current.filter((y) => y !== x && !(!x.includes('/') && y.startsWith(`${x}/`))))}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <label className="lbl" htmlFor={`${id}q`}>
        Add a record or an option (search ids and titles)
      </label>
      <input id={`${id}q`} className="field" value={q} onChange={(x) => setQ(x.target.value)} placeholder="I-001, W1, a title…" />
      {matches.length > 0 && (
        <ul className="belong-m" role="list">
          {matches.map((m) => (
            <li key={m.id}>
              <span className="mono">{m.id}</span> <span className="muted">{m.kind === 'option' ? 'option' : m.kind}</span> {m.title}
              <button
                className="btn small"
                type="button"
                disabled={busy > 0}
                onClick={async () => {
                  if (await save([...current, m.id])) setQ('');
                }}
              >
                Add
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The attachments of one record from the state: evidence that shows `id`, oldest first. */
export const evidenceOf = (s: StateResponse, id: string): Evidence[] => s.evidence.filter((e) => e.links.includes(id)).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));

/** Focus the tile that opened a picture, once the page shows its list again. */
export function focusTile(id: string): void {
  window.setTimeout(() => focusEl(document.querySelector<HTMLElement>(`[data-ev="${id}"]`)), 60);
}

export { hashOf };
