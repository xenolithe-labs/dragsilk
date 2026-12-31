// The phone layout: detected here (a coarse pointer and 640 px or less), its parts shared by the Shell and the views, and the
// pages only a phone needs (More, My changes, Jump to a record, This phone). A fine pointer never renders any of this.
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { StateResponse } from '../../src/lib/types.ts';
import { SEV_WORD } from './derive.ts';
import { hashOf, stableHash } from './hash.ts';
import { cycleTheme, themeWord, useTheme } from './theme.ts';
import { useStore } from './store.tsx';
import { useHasFeatures } from './r4feat.ts';
import { CodeLinks } from './views/r4doctor.tsx';
import { KIND_WORD, NOTHING_ELSE, useFound } from './r4search.ts';
import { releaseName } from './relname.ts';
export { PhoneRoute as PhonePage } from './pair.tsx';

/* ───────────────────────── detection ───────────────────────── */

const mq = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
const phoneNow = (): boolean => !!mq?.matches && window.innerWidth <= 640;
const subscribe = (cb: () => void): (() => void) => {
  window.addEventListener('resize', cb);
  mq?.addEventListener('change', cb);
  return () => {
    window.removeEventListener('resize', cb);
    mq?.removeEventListener('change', cb);
  };
};
const subscribeCoarse = (cb: () => void): (() => void) => {
  mq?.addEventListener('change', cb);
  return () => mq?.removeEventListener('change', cb);
};
/** True on a touch screen of any width (a coarse pointer): there is no keyboard to name, so no key hints. */
export const useCoarse = (): boolean => useSyncExternalStore(subscribeCoarse, () => !!mq?.matches, () => false);
/** True on a coarse pointer at 640 px or less: the page then draws the phone layout. */
export const usePhone = (): boolean => useSyncExternalStore(subscribe, phoneNow, () => false);

/* ───────────────────────── chrome shared with the views ───────────────────────── */

export interface BugNav {
  label: string;
  onPrev: () => void;
  onNext: () => void;
  canStep: boolean;
}
interface Chrome {
  dockEl: HTMLElement | null;
  setDockEl: (e: HTMLElement | null) => void;
  /** A docked action bar is on screen; `reserve` keeps the 44 px slot for the Undo band above it. */
  dock: { reserve: boolean } | null;
  setDock: (d: { reserve: boolean } | null) => void;
  bugLabel: string | null;
  setBugLabel: (l: string | null) => void;
  bugNav: React.RefObject<BugNav | null>;
}
const ChromeCtx = createContext<Chrome | null>(null);

export function PhoneProvider({ children }: { children: ReactNode }) {
  const [dockEl, setDockEl] = useState<HTMLElement | null>(null);
  const [dock, setDock] = useState<{ reserve: boolean } | null>(null);
  const [bugLabel, setBugLabel] = useState<string | null>(null);
  const bugNav = useRef<BugNav | null>(null);
  const v = useMemo(() => ({ dockEl, setDockEl, dock, setDock, bugLabel, setBugLabel, bugNav }), [dockEl, dock, bugLabel]);
  return <ChromeCtx.Provider value={v}>{children}</ChromeCtx.Provider>;
}
export function useChrome(): Chrome {
  const c = useContext(ChromeCtx);
  if (!c) throw new Error('no phone chrome');
  return c;
}

/** Content for the docked bar at the bottom of the screen (judge, answer, reorder, edit pages); replaces the view bar. */
export function Dock({ children, reserve = true }: { children: ReactNode; reserve?: boolean }) {
  const { dockEl, setDock } = useChrome();
  useEffect(() => {
    setDock({ reserve });
    return () => setDock(null);
  }, [reserve, setDock]);
  return dockEl ? createPortal(children, dockEl) : null;
}

/** The Bugs view tells the top bar where the person is in the list as filtered. */
export function useBugNav(nav: BugNav | null): void {
  const { setBugLabel, bugNav } = useChrome();
  bugNav.current = nav;
  const label = nav?.label ?? null;
  useEffect(() => {
    setBugLabel(label);
    return () => setBugLabel(null);
  }, [label, setBugLabel]);
}

/** A text field has focus (the phone's keyboard is up): the reserved Undo slot folds away. */
export function useTyping(): boolean {
  const [t, setT] = useState(false);
  useEffect(() => {
    let down = false;
    const on = () => {
      const a = document.activeElement as HTMLElement | null;
      const text = !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|file)$/.test((a as HTMLInputElement).type)));
      setT(text);
    };
    // The slot comes back when the field loses focus. If that is because a finger went down on a button, wait until the finger is up: a
    // layout that moves between touch start and touch end makes the browser drop the tap (the first tap on "Add 1 file" was lost this way).
    let after: (() => void) | null = null;
    const up = () => {
      down = false;
      if (after) {
        const f = after;
        after = null;
        window.setTimeout(f, 80);
      }
    };
    const out = () =>
      window.setTimeout(() => {
        if (down) after = on;
        else on();
      }, 0);
    const pd = () => (down = true);
    document.addEventListener('focusin', on);
    document.addEventListener('focusout', out);
    document.addEventListener('pointerdown', pd, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    return () => {
      document.removeEventListener('focusin', on);
      document.removeEventListener('focusout', out);
      document.removeEventListener('pointerdown', pd, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
    };
  }, []);
  return t;
}

export const NO_REACH = 'Cannot reach the tracker: nothing saved';
/** Every control that writes: off while the tracker cannot be reached, and the words that say why. */
export function useWritable(): { blocked: boolean; why: string } {
  const { outage, ro } = useStore();
  return { blocked: !!outage || ro, why: outage ? NO_REACH : '' };
}

/* ───────────────────────── small parts ───────────────────────── */

export const Chevron = () => (
  <svg className="pchev" width="8" height="14" viewBox="0 0 8 14" aria-hidden="true">
    <path d="M1 1l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
export const Icon = ({ k }: { k: 'back' | 'up' | 'down' | 'search' }) => (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {k === 'back' && <path d="M19 11H4M10 4.5 3.5 11 10 17.5" />}
    {k === 'up' && <path d="M11 19V4M4.5 10 11 3.5 17.5 10" />}
    {k === 'down' && <path d="M11 3v15M4.5 12 11 18.5 17.5 12" />}
    {k === 'search' && (
      <>
        <circle cx="9.5" cy="9.5" r="6" />
        <path d="m14 14 5 5" />
      </>
    )}
  </svg>
);

/** One row of a page of rows (More). */
function Row({ href, onClick, children, value }: { href?: string; onClick?: () => void; children: ReactNode; value?: ReactNode }) {
  const inner = (
    <>
      <span className="pr-l">{children}</span>
      {value && <span className="pr-v">{value}</span>}
      <Chevron />
    </>
  );
  return href ? (
    <a className="prow" href={href}>
      {inner}
    </a>
  ) : (
    <button className="prow" type="button" onClick={onClick} data-keep>
      {inner}
    </button>
  );
}

/* ───────────────────────── More ───────────────────────── */

export function MorePage() {
  const { state, readAt, history, version } = useStore();
  const unread = history.filter((r) => !r.acknowledged).length;
  const hasFeatures = useHasFeatures(version);
  const theme = useTheme();
  const hh = readAt ? readAt.toTimeString().slice(0, 5) : '--:--';
  return (
    <div className="ppage" data-keep>
      <h1 className="sr">More</h1>
      <div className="prows">
        <Row href="#/history" value={unread ? `${unread} not read` : undefined}>
          History
        </Row>
        <Row href="#/comments">Comments</Row>
        {hasFeatures && <Row href={hashOf('features')}>Features</Row>}
        <Row href={hashOf('research')}>Research</Row>
        <Row href={hashOf('evidence')} value={`${state?.evidence?.length ?? 0}`}>
          Evidence
        </Row>
        <Row href={hashOf('archive')} value={`${state?.archive?.length ?? 0} records`}>
          Archive
        </Row>
        <Row href="#/jump">Jump to a record</Row>
        <Row onClick={cycleTheme} value={themeWord(theme)}>
          Theme
        </Row>
        <Row href="#/phone">This phone</Row>
        <div className="prow plain">
          <span className="pr-l">Data read {hh}</span>
          <button className="btn" type="button" data-keep onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
      {state?.health && <HealthLines />}
      <div className="hpanel-in pcodelinks" data-keep>
        <CodeLinks />
      </div>
    </div>
  );
}

function HealthLines() {
  const { state } = useStore();
  const h = state!.health!;
  const when = (v: string | null) => (v ? v.replace('T', ' ').slice(0, 16) : 'never');
  return (
    <section className="phealth" data-keep aria-labelledby="phealth-h">
      <h2 className="ph" id="phealth-h">
        State of the tracker
      </h2>
      <ul>
        <li>Records: {h.lastExportAt ? `written to the text export ${when(h.lastExportAt)}` : 'not exported yet'}</li>
        {h.backupMounted !== null && <li>{h.backupMounted === false ? 'No backup: the drive is not connected' : `Last backup: ${when(h.lastBackupAt)}`}</li>}
        <li>Bug files read {when(h.bugSyncAt)}</li>
      </ul>
    </section>
  );
}

/* ───────────────────────── Jump to a record ───────────────────────── */

interface Hit {
  id: string;
  kind: string;
  title: string;
  line: string;
  href: string;
}

export function jumpIndex(s: StateResponse): Hit[] {
  const out: Hit[] = [];
  const seen = new Set<string>();
  const add = (h: Hit) => {
    if (seen.has(h.id)) return;
    seen.add(h.id);
    out.push(h);
  };
  for (const d of s.decisions) add({ id: d.id, kind: 'Decision', title: d.title, line: d.status === 'open' ? (d.turn?.who === 'agent' ? "agent's turn" : 'waiting on you') : d.status, href: stableHash(d.id) });
  for (const w of s.work) add({ id: w.id, kind: 'Work', title: w.title, line: w.state === 'waiting' && w.waiting_on === 'owner' ? (w.waiting_on_effective === 'agent' ? (w.turn?.cause === 'decision-answered' ? "answered, the agent's next step" : "waiting on an agent's reply") : 'waiting on you') : w.state, href: stableHash(w.id) });
  for (const b of s.bugs) add({ id: b.id, kind: 'Bug', title: b.title, line: `${SEV_WORD[b.owner?.severity ?? b.severity] ?? b.severity}, ${b.status}`, href: hashOf('bugs', b.id, { tab: 'all' }) });
  for (const i of s.items) add({ id: i.id, kind: 'Item', title: i.title, line: `${releaseName(i.release)} · ${i.status}`, href: stableHash(i.id) });
  for (const e of s.evidence) add({ id: e.id, kind: 'Evidence', title: e.title || e.file, line: e.kind, href: stableHash(e.id) });
  for (const a of s.archive ?? []) add({ id: a.id, kind: 'Archived', title: a.title, line: a.kind, href: stableHash(a.id) });
  return out;
}

export function JumpPage() {
  const { state: s } = useStore();
  const [q, setQ] = useState('');
  const idx = useMemo(() => (s ? jumpIndex(s) : []), [s]);
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const { rows: found, settled } = useFound(q);
  const local = terms.length
    ? idx
        .filter((h) => {
          const hay = `${h.id} ${h.title}`.toLowerCase();
          return terms.every((t) => hay.includes(t));
        })
        .sort((a, b) => Number(b.id.toLowerCase().startsWith(terms[0]!)) - Number(a.id.toLowerCase().startsWith(terms[0]!)))
    : [];
  // G2: the server also finds archived records (marked) and feature ids
  const have = new Set(local.map((h) => h.id));
  const hits: Hit[] = [
    ...local,
    ...found.filter((f) => !have.has(f.id)).map((f): Hit => ({ id: f.id, kind: KIND_WORD[f.kind] ?? f.kind, title: f.title, line: f.archived ? 'archived' : (f.status ?? ''), href: stableHash(f.id) })),
  ].slice(0, 40);
  return (
    <div className="ppage" data-keep>
      <h1 className="sr">Jump to a record</h1>
      <div className="jump-f">
        <label className="sr" htmlFor="jump-q">
          Search titles and ids
        </label>
        <input id="jump-q" className="field" type="search" enterKeyHint="search" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="A title, or an id like W1 or I-001" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      {terms.length > 0 && hits.length === 0 && <p className="empty" role="status">{settled ? `No record matches. ${NOTHING_ELSE}` : 'Looking…'}</p>}
      <ul className="jump-l" aria-label="Records">
        {hits.map((h) => (
          <li key={h.id}>
            <a href={h.href}>
              <span className="itype">{h.kind}</span>
              <span className="jt">
                <span className="mono nobreak">{h.id.replace(/^BUG-/, '')}</span> {h.title}
              </span>
              <span className="muted">{h.line}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ───────────────────────── typed text kept when the person comes back ───────────────────────── */

const drafts = new Map<string, string>();
const KEY = (k: string): string => `tracker-draft:${k}`;
// typed text also goes to sessionStorage, so a page a phone reloads in the background still has it
const readDraft = (k: string): string | undefined => {
  const m = drafts.get(k);
  if (m !== undefined) return m;
  try {
    return sessionStorage.getItem(KEY(k)) ?? undefined;
  } catch {
    return undefined;
  }
};
const writeDraft = (k: string, v: string | null): void => {
  if (v === null) drafts.delete(k);
  else drafts.set(k, v);
  try {
    if (v === null) sessionStorage.removeItem(KEY(k));
    else sessionStorage.setItem(KEY(k), v);
  } catch {
    /* a sandboxed page may not touch it */
  }
};
/** A text the person typed on a page of its own (an edit, a comment): kept in memory until it is sent, so Back and return find it again. */
export function useDraft(key: string, initial = ''): [string, (v: string) => void, () => void] {
  const [v, setV] = useState(() => readDraft(key) ?? initial);
  return [
    v,
    (x: string) => {
      writeDraft(key, x);
      setV(x);
    },
    () => {
      writeDraft(key, null);
      setV(initial);
    },
  ];
}
export const hasDraft = (key: string): boolean => readDraft(key) !== undefined;

/** What "Try again" in the Not saved band runs: the screen that failed registers its own save, so the flow goes on as it would have. */
const retryHandler: { fn: (() => void | Promise<void>) | null } = { fn: null };
export function useRetryWith(fn: () => void | Promise<void>): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const h = () => ref.current();
    retryHandler.fn = h;
    return () => {
      if (retryHandler.fn === h) retryHandler.fn = null;
    };
  }, []);
}
export const currentRetry = (): (() => void | Promise<void>) | null => retryHandler.fn;
