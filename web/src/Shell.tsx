import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { HealthInfo } from '../../src/lib/types.ts';
import { decisionAgentTurn, markedView, toJudgeCount, youWait } from './derive.ts';
import { fmtLocal, focusEl, focusHeading, keepFocus, resetDocumentScroll, scrollWithin } from './util.ts';
import { PhoneFrame } from './PhoneShell.tsx';
import { usePhone } from './phone.tsx';
import { cycleTheme, themeWord, useTheme } from './theme.ts';
import { useUndo } from './undo.ts';
import { unreadWords } from './r3.ts';
import { useR3 } from './r3ctx.tsx';
import { go, hashOf, useRoute, type View } from './hash.ts';
import { useStore } from './store.tsx';
import { Glyph, Notice, plural } from './ui.tsx';
import { inDecisionRegion } from './dcfocus.ts';
import { CodeLinks } from './views/r4doctor.tsx';
import { useHasFeatures } from './r4feat.ts';
import { useNetworkOn } from './net.ts';

export const NAV: { id: View; label: string; short: string; ic: string; badge: 'work' | 'bugs' | 'decisions' | null }[] = [
  { id: 'roadmap', label: 'Roadmap', short: 'Roadmap', ic: 'ic-road', badge: null },
  { id: 'initiatives', label: 'Initiatives', short: 'Initiatives', ic: 'ic-init', badge: null },
  { id: 'features', label: 'Features', short: 'Features', ic: 'ic-feat', badge: null },
  { id: 'research', label: 'Research', short: 'Research', ic: 'ic-res', badge: null },
  { id: 'work', label: 'Work in flight', short: 'Work', ic: 'ic-work', badge: 'work' },
  { id: 'bugs', label: 'Bugs and backlog', short: 'Bugs', ic: 'ic-bug', badge: 'bugs' },
  { id: 'decisions', label: 'Decisions', short: 'Decisions', ic: 'ic-dec', badge: 'decisions' },
  { id: 'evidence', label: 'Evidence', short: 'Evidence', ic: 'ic-ev', badge: null },
  { id: 'archive', label: 'Archive', short: 'Archive', ic: 'ic-ar', badge: null },
];
/** The phone's view bar has five places: Evidence and Archive live under "…" (More). */
export const PHONE_NAV = NAV.filter((v) => v.id !== 'evidence' && v.id !== 'archive' && v.id !== 'features' && v.id !== 'research');
export const BADGE_WORD = { work: 'for you', bugs: 'to judge', decisions: 'open' } as const;

const hhmm = (d: Date | null): string => (d ? d.toTimeString().slice(0, 5) : '--:--');

/** Words for a change in the strip: "You ..." rather than "owner ...". */
export const youSay = (s: string): string => s.replace(/^owner /, 'You ');

export { useUndo } from './undo.ts';

export function Shell({ children }: { children: ReactNode }) {
  const { state, live, readAt, error, clearError, ro, busy, status, clearStatus, setStatus, outage, history, version } = useStore();
  const route = useRoute();
  const marked = markedView(route, state);
  const theme = useTheme();
  const phone = usePhone();
  const [menu, setMenu] = useState(false); // the "..." menu
  const [health, setHealth] = useState(false); // Health: a panel over the page
  const { undoLast, undoOne } = useUndo();
  const r3 = useR3();
  const hasFeatures = useHasFeatures(version);
  const networkOn = useNetworkOn();
  const healthBtn = useRef<HTMLButtonElement>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Health is a panel over the page: it opens with focus inside it, closes on Esc, on its Close and on navigation, and gives focus back
  // to the control that opened it (Health, or "..." when Health is in the menu). The "..." menu closes the same ways.
  const giveBack = (): void => {
    window.setTimeout(() => (healthBtn.current && healthBtn.current.offsetParent !== null ? healthBtn.current : moreBtn.current)?.focus(), 0);
  };
  const toggleHealth = (open?: boolean): void => {
    const next = open ?? !health;
    setMenu(false);
    setHealth(next);
    if (next) window.setTimeout(() => document.getElementById('health')?.focus({ preventScroll: true }), 0);
    else giveBack();
  };
  useEffect(() => {
    const on = () => {
      setHealth(false);
      setMenu(false);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    if (!health && !menu) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role=dialog][aria-modal=true]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (health) toggleHealth(false);
      else {
        setMenu(false);
        moreBtn.current?.focus();
      }
    };
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menu && !menuRef.current?.contains(t) && !moreBtn.current?.contains(t)) setMenu(false);
    };
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', down, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', down, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [health, menu]);
  useEffect(() => {
    if (menu) menuRef.current?.querySelector<HTMLElement>('[role=menuitem]:not([hidden])')?.focus();
  }, [menu]);
  const menuKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])].filter((x) => x.offsetParent !== null);
    if (!items.length) return;
    e.preventDefault();
    const k = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (k + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[to]!.focus();
  };
  const viewTitle = route.view === 'history' || route.page === 'changes' ? 'History' : route.page === 'release' && !marked ? 'Release' : (NAV.find((v) => v.id === marked)?.label ?? 'Dragsilk');

  // The band belongs to the screen it was made on: the next navigation clears it (except the one its own "Show ..." makes), and it
  // clears by itself 10 s after it appears unless the pointer or the focus is on it. Undo stays in History.
  const statusRef = useRef(status);
  statusRef.current = status;
  const madeAt = useRef(0);
  useEffect(() => {
    const on = () => {
      const st = statusRef.current;
      if (!st) return;
      // a band made a moment ago belongs to the screen the save returns to (an edit page saves, then goes Back): it stays
      if (Date.now() - madeAt.current < 1500) return;
      if (st.keep) setStatus({ ...st, keep: false });
      else clearStatus();
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, [setStatus, clearStatus]);
  // One change has one Undo on screen: History lists it with its own Undo, so no band shows while History is the page (and the band is
  // dropped on arriving there, so it is not back after leaving). Walk F12.
  const onHistory = route.view === 'history';
  useEffect(() => {
    if (onHistory && statusRef.current) clearStatus();
  }, [onHistory, clearStatus]);
  const shown = onHistory ? null : status;
  const bandKey = status ? `${status.seq ?? ''}|${status.text}` : '';
  useEffect(() => {
    if (bandKey) madeAt.current = Date.now();
  }, [bandKey]);
  useEffect(() => {
    if (!bandKey) return;
    let t = 0;
    const tick = () => {
      const el = document.querySelector('.bandslot');
      if (el && (el.matches(':hover') || el.contains(document.activeElement))) {
        t = window.setTimeout(tick, 2000);
        return;
      }
      clearStatus();
    };
    t = window.setTimeout(tick, 10000);
    return () => window.clearTimeout(t);
  }, [bandKey, clearStatus]);

  // The document itself never scrolls: whatever tried to scroll it is put back.
  useEffect(() => {
    const back = () => resetDocumentScroll();
    const els: (Element | Document | null)[] = [document, document.querySelector('.wrap'), document.querySelector('.app')];
    els.forEach((e) => e?.addEventListener('scroll', back));
    return () => els.forEach((e) => e?.removeEventListener('scroll', back));
  }, []);

  // A view chosen from the top bar (or "Judge the N bugs") puts focus on its heading, so the next Tab is in the content.
  const seenView = useRef(route.view);
  useEffect(() => {
    if (seenView.current === route.view) return;
    seenView.current = route.view;
    window.setTimeout(() => {
      // the new view may already have put focus where it belongs (a row the band's "Show it" link names): do not take it away
      const a = document.activeElement as HTMLElement | null;
      if (a && a !== document.body && !/^H\d$/.test(a.tagName) && document.querySelector('main')?.contains(a) && a.offsetParent !== null) return;
      focusHeading();
    }, 30);
    window.setTimeout(keepFocus, 400); // a view that opens its record by itself (Bugs) has its heading by now
  }, [route.view]);
  const cycle = cycleTheme;

  useEffect(() => {
    if (ro) return;
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'z' || e.key === 'Z') {
        // G14: on the Decisions page Z acts only with focus in the list or the open decision
        if (route.view === 'decisions' && !inDecisionRegion(t)) return;
        e.preventDefault();
        void undoLast();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [ro, undoLast, route.view]);

  // Keyboard into the lists: from the top of a fresh page (focus on the body or the view's heading) Down arrow or J goes to the first row,
  // so no Tab is needed first; in a list that has no arrow keys of its own the arrows then step from row to row. The Roadmap keeps its single
  // Tab stop into its rows (its own arrows are in the row).
  useEffect(() => {
    if (phone) return;
    const ROWS: Record<string, string> = { roadmap: '[data-row]', work: 'a.wr', bugs: '.bi-wrap a.bi', decisions: 'a.dc-i', evidence: 'a.tile', archive: '.ar-r .t a' };
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (route.page || route.q['large'] || route.q['compare']) return;
      const sel = ROWS[route.view];
      const a = document.activeElement as HTMLElement | null;
      if (!sel || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || a?.isContentEditable) return;
      const shown = [...document.querySelectorAll<HTMLElement>(`main ${sel}`)].filter((r) => r.offsetParent !== null && !r.closest('details:not([open])'));
      if (route.view === 'decisions' && (!a || a === document.body) && !inDecisionRegion(null) && (e.key === 'j' || e.key === 'J')) return; // G14: J with nothing focused does nothing here
      const atTop = !a || a === document.body || (a.tagName === 'H1' && !!a.closest('main'));
      const down = e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J';
      const listOnly = !route.id || route.view === 'bugs'; // Bugs opens its first bug by itself
      if (atTop && down && listOnly) {
        const first = shown.find((r) => r.tabIndex === 0) ?? shown[0];
        if (first) {
          e.preventDefault();
          focusEl(first);
        }
      } else if (a && route.view !== 'roadmap' && listOnly && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && shown.includes(a)) {
        const n = shown[shown.indexOf(a) + (e.key === 'ArrowDown' ? 1 : -1)];
        if (n) {
          e.preventDefault();
          focusEl(n);
        }
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [phone, route]);

  const badges = {
    work: state ? state.work.filter((w) => youWait(state, w)).length : 0,
    bugs: state ? toJudgeCount(state) : 0,
    decisions: state ? state.decisions.filter((d) => d.status === 'open' && !decisionAgentTurn(d)).length : 0,
  };
  const unread = history.filter((r) => !r.acknowledged).length;
  const themeWordNow = themeWord(theme);
  const readWord = ro && state ? `Snapshot of ${fmtLocal(state.now)}` : outage ? `Out of date: last read ${hhmm(readAt)}` : `Data read ${hhmm(readAt)}`;
  const mainRef = useRef<HTMLElement>(null);

  // While the database is out the page keeps what it last showed, marked as out of date, and writes nothing: every control
  // that would write is disabled (and the store refuses a write anyway). Links, Back and "Try again" keep working.
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    // What reads or navigates stays alive: tabs, pills and toggles, search and sort fields, Back, Previous and Next, the large
    // view's steps, the compare switch, the filters. What writes (every button that sends, and every field that is typed
    // into to be sent) is disabled.
    const sel = 'button, input, textarea, select';
    const keep = '[data-keep], [role=tab], [aria-pressed], input[type=search], .search, .rp-bar, .cmpbar, .lg-bar, .lg-step, .flip, .dc-back, .tabs, .fbar, .xb-f, .ev-f, .bb-tools, .ar-foot, .dt-nav, .skip, .dc-i';
    const apply = () => {
      for (const n of el.querySelectorAll<HTMLInputElement>(sel)) {
        const stays = n.matches(keep) || n.closest(keep) !== null || (n instanceof HTMLInputElement && n.type === 'radio' && n.closest('.dopt, .cmp-oh, .seg') !== null);
        if (outage && !stays) {
          if (!n.disabled) {
            n.disabled = true;
            n.dataset['od'] = '1';
          }
        } else if (n.dataset['od']) {
          n.disabled = false;
          delete n.dataset['od'];
        }
      }
    };
    apply();
    if (!outage) return;
    const mo = new MutationObserver(apply);
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [outage]);

  // A tab opens at its top (the page area scrolls inside itself, so the browser would carry the old position over); Back and Forward put a page back
  // where it was. Each history entry is tagged once (`r3k`), and the position of the entry we leave is kept under that tag.
  const scrollMem = useRef({ saved: new Map<string, number>(), key: '' });
  useEffect(() => {
    const tag = (): string => {
      const st = (window.history.state ?? {}) as { r3k?: string };
      if (st.r3k) return st.r3k;
      const k = Math.random().toString(36).slice(2);
      window.history.replaceState({ ...st, r3k: k }, '');
      return k;
    };
    scrollMem.current.key = tag();
    // the position is kept as it is scrolled: by the time of the hashchange the next page may already have replaced (and shortened) this one
    const seen = (e: Event) => {
      if (mainRef.current && e.target === mainRef.current) scrollMem.current.saved.set(scrollMem.current.key, mainRef.current.scrollTop);
    };
    const on = () => {
      const m = scrollMem.current;
      m.key = tag();
    };
    document.addEventListener('scroll', seen, true);
    window.addEventListener('hashchange', on);
    return () => {
      document.removeEventListener('scroll', seen, true);
      window.removeEventListener('hashchange', on);
    };
  }, []);
  const pageKey = route.page ? `${route.page}/${route.id ?? ''}` : route.view;
  useEffect(() => {
    // a page reached by Back or Forward is a history entry we tagged before (its position is kept); one reached by a link is not tagged yet
    const k = (window.history.state as { r3k?: string } | null)?.r3k;
    const want = k ? (scrollMem.current.saved.get(k) ?? 0) : 0;
    let tries = 0;
    let t = 0;
    const put = () => {
      const el = mainRef.current;
      if (!el) return;
      el.scrollTop = want;
      // a page that is still reading its data is too short to scroll to the old place yet
      if (want && Math.abs(el.scrollTop - want) > 2 && tries++ < 20) t = window.setTimeout(put, 60);
    };
    put();
    return () => window.clearTimeout(t);
  }, [pageKey]);

  if (phone) return <PhoneFrame mainRef={mainRef}>{state ? children : <Loading />}</PhoneFrame>;

  return (
    <div className="wrap" {...(busy > 0 ? { 'data-busy': '1' } : {})}>
      <div className="app">
        {route.view === 'roadmap' && !route.page && !ro && (
          <a
            className="skip"
            href="#jumpnav"
            onClick={(e) => {
              e.preventDefault();
              document.querySelector<HTMLElement>('#jumpnav a')?.focus();
            }}
          >
            Jump to a release
          </a>
        )}
        <a
          className="skip"
          href="#main"
          onClick={(e) => {
            e.preventDefault(); // the hash belongs to the router
            focusHeading();
          }}
        >
          Skip to the view
        </a>
        <header className="topbar">
          <div className="brand">
            <i className="logo" aria-hidden="true" />
            <span className="brand-n">Dragsilk</span>
            <span className="vtitle">{viewTitle}</span>
          </div>
          <nav className="views" aria-label="Views">
            {NAV.filter((v) => v.id !== 'features' || hasFeatures).map((v) => {
              const n = v.badge ? badges[v.badge] : 0;
              return (
                <a key={v.id} href={hashOf(v.id)} className={`nv${v.id === 'archive' ? ' nv-ar' : ''}${v.id === 'archive' || v.id === 'evidence' ? ' nv-lo' : ''}${v.id === 'features' ? ' nv-feat' : ''}${v.id === 'research' ? ' nv-res' : ''}`} aria-current={marked === v.id && !health ? 'page' : undefined}>
                  <i className={`ic ${v.ic}`} aria-hidden="true" />
                  <span className="nl">{v.label}</span>
                  <span className="ns">{v.short}</span>
                  {v.badge && n > 0 && (
                    <span className="nbadge">
                      <b>{n}</b>
                      <span className="nb-w"> {BADGE_WORD[v.badge]}</span>
                      <span className="sr"> {BADGE_WORD[v.badge]}</span>
                    </span>
                  )}
                </a>
              );
            })}
          </nav>
          <div className="tools">
            {live === 'lost' && !ro && (
              <span className="notlive" role="status">
                Not live: reload
              </span>
            )}
            <button type="button" className="btn quiet hbtn" ref={healthBtn} aria-expanded={health} aria-controls="health" onClick={() => toggleHealth()} data-keep>
              Health
            </button>
            {!ro && (
              <button type="button" className="btn quiet jump4" aria-label="Jump to a record" title="Jump to a record" onClick={() => r3.open({ type: 'jump' })}>
                <span className="jfull">Jump to a record</span>
                <span className="jmid">Jump</span>
                <svg className="jico" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                  <circle cx="6.5" cy="6.5" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  <path d="M10 10l4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            )}
            {!ro && unread > 0 && (
              <a className="pend" href="#/history" title={`${unreadWords(unread)}. The agent reads your changes with dragsilk feed; until it has, you can undo them in History.`} aria-current={route.view === 'history' ? 'page' : undefined}>
                <i className="g g-mine" aria-hidden="true" />
                <b>{unread}</b>
                <span className="pw" aria-hidden="true"> {unread === 1 ? 'change' : 'changes'} the agent has not read yet</span>
                <span className="pw-s" aria-hidden="true"> unread</span>
                <span className="sr"> {unreadWords(unread)}. Open History</span>
              </a>
            )}
            <button type="button" className="btn quiet more" ref={moreBtn} aria-haspopup="menu" aria-expanded={menu} aria-controls="more-menu" aria-label="More" title="More" onClick={() => { setHealth(false); setMenu((m) => !m); }} data-keep>
              &#8943;
            </button>
          </div>
        </header>
        {health && <HealthPanel h={state?.health ?? null} readWord={readWord} onClose={() => toggleHealth(false)} />}
        <div className="top-rows">
          {menu && (
            <div className="menu" id="more-menu" role="menu" aria-label="More" ref={menuRef} onKeyDown={menuKey}>
              <a className="mi" role="menuitem" href="#/history" onClick={() => setMenu(false)}>
                History{unread > 0 ? ` (${unreadWords(unread)})` : ''}
              </a>
              <a className="mi" role="menuitem" href="#/comments" onClick={() => setMenu(false)}>
                Comments
              </a>
              {hasFeatures && (
                <a className="mi mi-feat" role="menuitem" href={hashOf('features')} onClick={() => setMenu(false)}>
                  Features
                </a>
              )}
              <a className="mi mi-res" role="menuitem" href={hashOf('research')} onClick={() => setMenu(false)}>
                Research
              </a>
              <button className="mi mi-health" role="menuitem" type="button" onClick={() => toggleHealth(true)}>
                Health and Code links
              </button>
              <a className="mi mi-lo" role="menuitem" href={hashOf('evidence')} onClick={() => setMenu(false)}>
                Evidence
              </a>
              <a className="mi mi-lo" role="menuitem" href={hashOf('archive')} onClick={() => setMenu(false)}>
                Archive
              </a>
              <button className="mi" role="menuitem" type="button" onClick={cycle}>
                Theme: {themeWordNow}
              </button>
              {networkOn && (
                <a className="mi" role="menuitem" href="#/phone" onClick={() => setMenu(false)}>
                  Open on your phone
                </a>
              )}
              <span className="mi-note" role="none">{live === 'lost' && !ro ? 'Not live: reload' : readWord}</span>
            </div>
          )}
          {outage && !ro && (
            <div className="banner bad outage" role="alert" id="outage">
              <Glyph k="fail" />
              <span>
                <b>{outage.kind === 'database' ? 'The database is not reachable.' : 'The tracker server is not reachable.'}</b> Start it with <span className="mono">pnpm start</span> in the tracker folder. The page shows what it last read at {hhmm(readAt)}, marked out of date, and nothing can be saved until it is back. It checks again every few seconds and updates by itself.
              </span>
            </div>
          )}
          <div className="r3">
            <div className={`bandslot${shown ? '' : ' x-idle'}`}>
              <div className={`x-band${shown?.kind === 'bad' ? ' x-bad' : shown?.kind === 'ok' ? ' x-ok' : ''}`} role="status" aria-live="polite">
                {shown && (
                  <>
                    <div className="x-bt">
                      {shown.lead && <b>{shown.lead}</b>}
                      {shown.lead && !/^[\s,;:.]/.test(shown.text) && shown.text ? ' ' : ''}
                      {shown.lead ? shown.text.replace(/^\s+/, shown.text.startsWith(' ') ? ' ' : '') : shown.text}
                    </div>
                    {shown.undo && !ro && (
                      <button className="btn small" type="button" disabled={busy > 0} onClick={() => void undoOne(shown.undo!.n)}>
                        Undo
                      </button>
                    )}
                    {shown.go && (
                      <a className="btn small quiet" href={shown.go.href} onClick={() => setStatus({ ...shown, keep: true })}>
                        {shown.go.label}
                      </a>
                    )}
                    {shown.show && (
                      <a
                        className="btn small quiet"
                        href={hashOf(shown.show.view, shown.show.id, shown.show.q)}
                        onClick={() => {
                          setStatus({ ...shown, keep: true });
                          window.setTimeout(() => scrollWithin(document.querySelector<HTMLElement>('.flash, .x-flash, [aria-current=true]'), 'center'), 120);
                        }}
                      >
                        Show it
                      </a>
                    )}
                    {shown.hist && route.view !== 'history' && (
                      <a className="btn small quiet" href="#/history" data-a="tohist">
                        See history
                      </a>
                    )}
                    <button type="button" className="btn small quiet ib" aria-label="Close this message" onClick={clearStatus}>
                      &#215;
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
          {error && (
            <div className="banner bad" role="alert">
              <Glyph k="fail" />
              <span>{error}</span>
              <button className="btn small" type="button" onClick={clearError}>
                Close
              </button>
            </div>
          )}
        </div>
        <main id="main" className={`main${outage ? ' stale' : ''}`} ref={mainRef} {...(outage ? { 'aria-describedby': 'outage' } : {})}>
          {state ? children : <Loading />}
        </main>
      </div>
    </div>
  );
}

function HealthPanel({ h, readWord, onClose }: { h: HealthInfo | null; readWord: string; onClose: () => void }) {
  const when = (v: string | null) => (v ? fmtLocal(v) : 'never');
  return (
    <section className="hpanel" id="health" role="region" aria-labelledby="health-h" tabIndex={-1}>
      <div className="hp-h">
        <h2 id="health-h">Health</h2>
        <span className="muted hp-sub">What is missing in the links, and when the tracker last wrote and read.</span>
        <button type="button" className="btn small" onClick={onClose} data-keep>
          Close<span className="sr"> Health</span> <kbd aria-hidden="true">Esc</kbd>
        </button>
      </div>
      {h && (
        <ul className="hl">
          <li>{readWord}</li>
          <li>
            Records: {h.lastExportAt ? `written to the text export ${when(h.lastExportAt)}` : 'not exported yet'}
            {h.exportProblem && <b className="bad-t"> · {h.exportProblem}</b>}
          </li>
          {(h.backupMounted !== null || h.backupProblem) && (
            <li>
              {h.backupMounted === false ? <b>No backup: the drive is not connected</b> : <>Last backup: {when(h.lastBackupAt)}</>}
              {h.backupProblem && <b className="bad-t"> · {h.backupProblem}</b>}
            </li>
          )}
          <li>
            Bug files read {when(h.bugSyncAt)}
            {h.bugSyncProblems.length > 0 && <b className="bad-t"> · {plural(h.bugSyncProblems.length, 'file')} could not be read</b>}
          </li>
          {h.outboxPending > 0 && (
            <li>
              <b>{plural(h.outboxPending, 'call')}</b> from the track tool {h.outboxPending === 1 ? 'is' : 'are'} waiting because the tracker was not reachable; they are sent when it is.
            </li>
          )}
          {h.outboxRefused > 0 && (
            <li>
              <b className="bad-t">{plural(h.outboxRefused, 'call')}</b> from the track tool {h.outboxRefused === 1 ? 'was' : 'were'} refused when sent later (see outbox/refused.jsonl).
            </li>
          )}
        </ul>
      )}
      <CodeLinks />
    </section>
  );
}

export function Loading() {
  const { loadError, refresh, outage } = useStore();
  if (outage)
    return (
      <div className="pad">
        <Notice
          title={outage.kind === 'database' ? 'The database is not reachable' : 'The tracker server is not reachable'}
          action={
            <button className="btn primary" type="button" data-keep onClick={() => void refresh()}>
              Try again
            </button>
          }
        >
          Start it with <span className="mono">pnpm start</span> in the tracker folder. This page checks again every few seconds and shows the data by itself when it is back.
        </Notice>
      </div>
    );
  if (loadError)
    return (
      <div className="pad">
        <Notice
          title="The tracker server cannot be reached"
          action={
            <button className="btn primary" type="button" onClick={() => void refresh()}>
              Try again
            </button>
          }
        >
          {loadError} Start it with <span className="mono">pnpm start</span> in the tracker folder, then try again.
        </Notice>
      </div>
    );
  return (
    <div className="pad">
      <p className="muted" role="status">
        Reading the tracker data...
      </p>
    </div>
  );
}

export { go };
