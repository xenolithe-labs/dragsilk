// The page's state: one /api/state, refetched on the server's "changed" event; every owner change through edit().
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { EditAction, EditResult, StateResponse } from '../../src/lib/types.ts';
import { ApiError, getState, postEdit, readOnly } from './api.ts';
import { gql, isOutage } from './graph.ts';
import { hashOf, type View } from './hash.ts';
import { changeWords, undoWords } from './words.ts';
import { loadBoards, loadHistory, r3write, refusal, type Boards, type HistoryRow, type WriteDone, type WriteName } from './r3.ts';

/** One line saying what just happened, with a way to see it. */
export interface Status {
  /** A bold first word of the band ("Minor" in "Minor saved on ..."). */
  lead?: string;
  text: string;
  show?: { view: View; id: string; q: Record<string, string> };
  /** The change the Undo button of the band takes back, and where the person lands afterwards (a hash). */
  undo?: { n: number; back?: string };
  /** Words for the link of the band ("Show it"), and where it goes (a hash): a restored item that landed in a folded group. */
  go?: { label: string; href: string; focus?: string };
  /** How the band looks: the owner's change (default), a plain good result, or a refusal. */
  kind?: 'mine' | 'ok' | 'bad';
  /** Offer "See history" (every band that names a change does, except on History itself). */
  hist?: boolean;
  /** Survive the next navigation (the band's own "Show ..." makes one). */
  keep?: boolean;
  /** Where to put focus when the band's "Show ..." link is followed (a row id). */
  seq?: number;
  /** Rows tinted as changed while the band is up (they clear with it). */
  flash?: string[];
}

/** A write that failed after the tap: the phone says "Not saved" and offers "Try again" with the same action. */
export interface Failed {
  action: EditAction;
  text: string;
}

export type Live = 'connecting' | 'live' | 'lost';

/** The database (or the whole server) cannot be reached: the page shows what it last had, marked stale, and writes nothing. */
export interface Outage {
  kind: 'database' | 'server';
  since: Date;
}

interface Store {
  state: StateResponse | null;
  /** Set when the first read failed (the server is not reachable). */
  loadError: string | null;
  /** Set while a read fails because the database or the server is not reachable; cleared by the next good read. */
  outage: Outage | null;
  live: Live;
  readAt: Date | null;
  /** Bumped on every successful read, so open records re-read their bodies. */
  version: number;
  busy: number;
  error: string | null;
  clearError: () => void;
  setError: (m: string) => void;
  refresh: () => Promise<void>;
  /** One owner change. Resolves to the result, or null after showing the error in plain words. */
  edit: (a: EditAction) => Promise<(EditResult & { ok: true }) | null>;
  ro: boolean;
  status: Status | null;
  clearStatus: () => void;
  setStatus: (s: Status | null) => void;
  failed: Failed | null;
  /** Run the failed write again. */
  retry: () => Promise<void>;
  clearFailed: () => void;
  /** Close the event stream and open it again, then read everything (wake from sleep). */
  reconnect: () => void;
  /** Round 3: the Roadmap, Initiatives and releases as the graph reads them (null before the first read, or in a snapshot). */
  boards: Boards | null;
  /** Every owner change, newest first (History, the top bar chip, Z). */
  history: HistoryRow[];
  /** The numbers of the owner changes made in this tab: Z and the band undo only these. */
  mine: ReadonlySet<number>;
  /** One round 3 write. Resolves to what the server answered, or to its refusal in plain words; the band is set from `band`. */
  write: (name: WriteName, args: Record<string, unknown>, band?: (d: WriteDone) => Status | null) => Promise<{ ok: true; done: WriteDone } | { ok: false; message: string }>;
}

const MINE_KEY = 'dragsilk-mine';
const readMine = (): Set<number> => {
  try {
    return new Set<number>(JSON.parse(sessionStorage.getItem(MINE_KEY) ?? '[]') as number[]);
  } catch {
    return new Set<number>();
  }
};

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('no store');
  return s;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StateResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [outage, setOutage] = useState<Outage | null>(null);
  const [live, setLive] = useState<Live>(readOnly ? 'live' : 'connecting');
  const [readAt, setReadAt] = useState<Date | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [boards, setBoards] = useState<Boards | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [mine, setMine] = useState<Set<number>>(readMine);
  const reconnectRef = useRef<() => void>(() => undefined);
  const out = outage !== null;
  const latest = useRef<StateResponse | null>(null);
  const outRef = useRef(false);
  outRef.current = out;
  const inflight = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  const remember = useCallback((n: number | null | undefined) => {
    if (!n || n <= 0) return;
    setMine((m) => {
      if (m.has(n)) return m;
      const next = new Set(m).add(n);
      try {
        sessionStorage.setItem(MINE_KEY, JSON.stringify([...next]));
      } catch {
        /* private mode: this tab forgets on reload */
      }
      return next;
    });
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (inflight.current) {
      again.current = true;
      return inflight.current;
    }
    const run = (async () => {
      try {
        // While the database or the server is out, ask one small question first: a full read is five requests, each held for seconds by the
        // dead database, and the browser lets one address have only six open at a time, so another tab of the tracker could not even load.
        if (outRef.current) {
          const h = await gql<{ health: { database: boolean } }>('{ health { database } }');
          if (!h.health.database) return; // still out: nothing more to ask
        }
        // the state, the Roadmap, Initiatives, releases and History are read together, so the page never shows two moments
        const [s, b, h] = await Promise.all([getState(), readOnly ? null : loadBoards().catch(() => null), readOnly ? null : loadHistory().catch(() => null)]);
        latest.current = s;
        if (b) setBoards(b);
        if (h) setHistory(h);
        setState(s);
        setReadAt(new Date());
        setLoadError(null);
        outRef.current = false;
        setOutage(null);
        setVersion((v) => v + 1);
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        setLoadError(m);
        if (isOutage(e)) outRef.current = true; // at once: the read that follows this one must already be the small question
        if (isOutage(e)) setOutage((o) => o ?? { kind: (e as ApiError).code === 'SERVER_GONE' ? 'server' : 'database', since: new Date() });
        else setLive((l) => (l === 'live' ? 'lost' : l));
      } finally {
        inflight.current = null;
        if (again.current) {
          again.current = false;
          void refresh();
        }
      }
    })();
    inflight.current = run;
    return run;
  }, []);

  useEffect(() => {
    void refresh();
    if (readOnly) return;
    let es: EventSource | null = null;
    let t: number | undefined;
    const connect = () => {
      es?.close();
      const e = new EventSource('/api/events');
      es = e;
      e.addEventListener('hello', () => {
        setLive('live');
        void refresh();
      });
      e.addEventListener('changed', () => {
        window.clearTimeout(t);
        t = window.setTimeout(() => void refresh(), 60);
      });
      e.onerror = () => {
        setLive('lost');
        // the stream cannot say why it closed: one small read does (a forgotten phone is sent to the pairing page there)
        void gql('{ health { database } }').catch(() => undefined);
      };
    };
    connect();
    // A phone that went to sleep has lost its stream without being told: on wake, open it again and read everything.
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      connect();
      void refresh();
    };
    reconnectRef.current = wake;
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
      es?.close();
    };
  }, [refresh]);

  // The server stays up when the database goes down and says nothing: ask for one small answer every few seconds, and read
  // everything again as soon as it fails (the outage is then shown) so the page notices by itself.
  useEffect(() => {
    if (readOnly || out) return;
    const i = window.setInterval(() => {
      if (document.hidden) return;
      gql('{ health { database } }').then(
        () => undefined,
        (e: unknown) => {
          if (isOutage(e)) void refresh();
        },
      );
    }, 4000);
    return () => window.clearInterval(i);
  }, [out, refresh]);

  // While the database or the server is out, read again every three seconds: the page recovers by itself.
  useEffect(() => {
    if (!out || readOnly) return;
    const i = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(i);
  }, [out, refresh]);

  const edit = useCallback(
    async (a: EditAction) => {
      if (out) {
        setError('The database is not reachable, so nothing can be saved now. The page will say when it is back.');
        return null;
      }
      setBusy((b) => b + 1);
      setFailed(null);
      // An undo has no record of its own in the answer and is not pending afterwards: name what it took back from the list as it was.
      const undone = a.action === 'undo' ? latest.current?.pending.find((p) => p.n === a.n) : undefined;
      try {
        const r = await postEdit(a, latest.current?.evidence ?? []);
        if (a.action !== 'undo') remember(r.change.n);
        setError(null);
        await refresh();
        const s = latest.current;
        if (s) {
          const c = s.pending.find((p) => p.n === r.change.n && r.change.n > 0) ?? r.change;
          const q: Record<string, string> = {};
          let show: Status['show'];
          if (a.action === 'roadmap.move' || a.action === 'item.add' || a.action === 'item.edit') show = { view: 'roadmap', id: '', q: { item: r.created ?? c.target, n: String(Date.now()) } };
          else if (a.action === 'bug.severity' || a.action.startsWith('queue') || a.action === 'comment') show = /^BUG-/.test(c.target) ? { view: 'bugs', id: c.target, q: { tab: 'all' } } : undefined;
          else if (a.action.startsWith('decision')) show = { view: 'decisions', id: c.target, q };
          else if (a.action === 'evidence.edit') show = { view: 'evidence', id: c.target, q };
          let go: Status['go'];
          if (a.action === 'restore') {
            const it = s.items.find((i) => i.id === a.id);
            if (it) go = { label: 'Show it in the Roadmap', href: hashOf('roadmap', '', { item: it.id, n: String(Date.now()) }) };
          }
          setStatus({ text: undone ? undoWords(undone, s) : changeWords({ ...c, target: r.created ?? c.target }, s), ...(show ? { show } : {}), ...(go ? { go } : {}), ...(a.action !== 'undo' && c.n > 0 && c.undo !== undefined ? { undo: { n: c.n } } : {}) });
        }
        return r;
      } catch (e) {
        if (isOutage(e)) {
          setOutage((o) => o ?? { kind: (e as ApiError).code === 'SERVER_GONE' ? 'server' : 'database', since: new Date() });
          setError('The database is not reachable, so this was not saved.');
          setFailed({ action: a, text: 'Not saved' });
        } else {
          setError(e instanceof ApiError ? e.message : 'Something went wrong while saving. Nothing was changed.');
          setFailed({ action: a, text: 'Not saved' });
        }
        return null;
      } finally {
        setBusy((b) => b - 1);
      }
    },
    [refresh, out, remember],
  );

  const write = useCallback<Store['write']>(
    async (name, args, band) => {
      if (out) return { ok: false, message: 'The database is not reachable, so nothing can be saved now. The page will say when it is back.' };
      setBusy((b) => b + 1);
      try {
        const done = await r3write(name, args);
        if (name !== 'undo') remember(done.change?.ownerN);
        await refresh();
        const st = band ? band(done) : null;
        if (st) setStatus({ ...st, seq: Date.now(), ...(name !== 'undo' && done.change?.ownerN && !st.undo ? { undo: { n: done.change.ownerN } } : {}) });
        return { ok: true, done };
      } catch (e) {
        if (isOutage(e)) setOutage((o) => o ?? { kind: (e as ApiError).code === 'SERVER_GONE' ? 'server' : 'database', since: new Date() });
        return { ok: false, message: refusal(e) };
      } finally {
        setBusy((b) => b - 1);
      }
    },
    [out, refresh, remember],
  );

  const retry = useCallback(async () => {
    if (failed) await edit(failed.action);
  }, [failed, edit]);

  const value = useMemo<Store>(
    () => ({
      state,
      loadError,
      outage,
      live,
      readAt,
      version,
      busy,
      error,
      clearError: () => {
        setError(null);
        setFailed(null);
      },
      setError,
      refresh,
      edit,
      ro: readOnly,
      status,
      clearStatus: () => setStatus(null),
      setStatus,
      failed,
      retry,
      clearFailed: () => {
        setFailed(null);
        setError(null);
      },
      reconnect: () => reconnectRef.current(),
      boards,
      history,
      mine,
      write,
    }),
    [boards, history, mine, write, failed, retry, status, state, loadError, outage, live, readAt, version, busy, error, refresh, edit],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Fetch a record body; re-read when the state is re-read. */
export function useRecordBody<T>(id: string | null, fetcher: (id: string) => Promise<T>): { data: T | null; error: ApiError | null; loading: boolean } {
  const { version } = useStore();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(false);
  const lastId = useRef<string | null>(null);
  const have = useRef(false);
  useEffect(() => {
    if (!id) {
      setData(null);
      setError(null);
      return;
    }
    let dead = false;
    if (lastId.current !== id) {
      setData(null);
      setLoading(true);
      have.current = false;
    }
    lastId.current = id;
    fetcher(id).then(
      (d) => {
        if (dead) return;
        have.current = true;
        setData(d);
        setError(null);
        setLoading(false);
      },
      (e: unknown) => {
        if (dead) return;
        setLoading(false);
        // while the database is out the record keeps what it last showed (the page says so at the top)
        if (isOutage(e)) {
          if (!have.current) setError(e as ApiError);
          return;
        }
        setError(e instanceof ApiError ? e : new ApiError(String(e), 0));
        setData(null);
      },
    );
    return () => {
      dead = true;
    };
  }, [id, version, fetcher]);
  return { data, error, loading };
}
