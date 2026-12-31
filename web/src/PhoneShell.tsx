// The phone's frame: a top bar for the kind of screen, bands for what is wrong, the content, and at the bottom either the
// view bar (a list screen) or a docked bar (a record screen), with the reserved slot for the band with Undo above a docked bar.
import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import { archivedRecord, decisionAgentTurn, toJudgeCount, youWait } from './derive.ts';
import { usePhoneTitle } from './pair.tsx';
import { releaseName, releaseProject } from './relname.ts';
import { goBack, hashOf, useRoute, type Route } from './hash.ts';
import { currentRetry, Icon, useChrome, useTyping } from './phone.tsx';
import { PHONE_NAV as NAV, BADGE_WORD } from './Shell.tsx';
import { unreadWords } from './r3.ts';
import { useStore } from './store.tsx';
import { useUndo } from './undo.ts';
import type { StateResponse } from '../../src/lib/types.ts';

const TITLES: Record<string, string> = { roadmap: 'Roadmap', initiatives: 'Initiatives', history: 'History', work: 'Work in flight', bugs: 'Bugs and backlog', decisions: 'Decisions', evidence: 'Evidence', archive: 'Archive', comments: 'Comments', features: 'Features', research: 'Research' };
const SUB_PAGES: Record<string, string> = { more: 'More', jump: 'Jump to a record', phone: 'This phone' };

type Screen = { kind: 'list'; title: string } | { kind: 'bug' } | { kind: 'record'; title: string; sub: string } | { kind: 'sub'; title: string; sub?: string; chip?: boolean; finish?: boolean };

/** What kind of screen the route is: a list (view bar), a bug, another record, or a page of its own (Back and a title). */
export function screenOf(route: Route, s: StateResponse | null, phonePageTitle = 'This phone'): Screen {
  if (route.page === 'phone') return { kind: 'sub', title: phonePageTitle };
  if (route.page && SUB_PAGES[route.page]) return { kind: 'sub', title: SUB_PAGES[route.page]! };
  if (route.page === 'changes') return { kind: 'list', title: 'History' };
  if (route.page === 'initiative') return { kind: 'list', title: 'Initiative' };
  if (route.page === 'release') return { kind: 'record', title: 'Release', sub: releaseProject(route.id) ? `${releaseName(route.id)} · ${releaseProject(route.id)}` : route.id };
  if (route.q['compare'] && route.view === 'decisions' && route.id) return { kind: 'sub', title: 'Compare', sub: `options of ${route.id}`, chip: true };
  if (route.q['large']) return { kind: 'sub', title: 'Picture', sub: route.id, chip: true };
  if (route.q['reorder']) return { kind: 'sub', title: route.q['moveto'] ? 'Move to' : 'Reorder', sub: route.q['moveto'] ? '' : 'Each move is saved at once', finish: !route.q['moveto'] };
  if (route.q['edit'] || route.q['comment']) return { kind: 'sub', title: route.q['comment'] ? 'Write a comment' : `Edit ${route.q['edit']}`, sub: /^BUG-/.test(route.id) ? `Bug ${route.id.replace(/^BUG-/, '').split('-')[0]}` : `${route.id} ${(s?.items.find((i) => i.id === route.id)?.title ?? '').slice(0, 40)}`.trim() };
  if (route.page === 'item') return { kind: 'record', title: 'Item', sub: route.id };
  if (s && archivedRecord(route, s)) return { kind: 'record', title: 'Archived', sub: route.id };
  if (route.id && route.view === 'bugs') return /^BUG-/.test(route.id) ? { kind: 'bug' } : { kind: 'record', title: 'Item', sub: route.id };
  if (route.id && route.view === 'decisions') return { kind: 'record', title: 'Decision', sub: route.id };
  if (route.id && route.view === 'work') return { kind: 'record', title: 'Work', sub: route.id };
  if (route.id && route.view === 'features') return { kind: 'record', title: 'Feature', sub: route.id };
  if (route.id && route.view === 'research') return { kind: 'record', title: 'Research', sub: route.id };
  if (route.id && route.view === 'evidence') return { kind: 'record', title: 'Evidence', sub: route.id };
  return { kind: 'list', title: TITLES[route.view] ?? 'Roadmap' };
}

const hhmm = (d: Date | null): string => (d ? d.toTimeString().slice(0, 5) : '--:--');

export function PhoneFrame({ children, mainRef }: { children: ReactNode; mainRef: RefObject<HTMLElement | null> }) {
  const { state, live, readAt, busy, status, clearStatus, setStatus, outage, failed, retry, refresh, ro, history } = useStore();
  const route = useRoute();
  const chrome = useChrome();
  const typing = useTyping();
  const { undoOne } = useUndo();
  const scr = screenOf(route, state, usePhoneTitle());
  const n = history.filter((r) => !r.acknowledged).length;

  // The page height follows what the person can see (the keyboard takes part of it).
  const [vvh, setVvh] = useState<number | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => {
      // a pinch zoom is the browser's own and is left alone: the page follows the visual viewport only while it is not zoomed (the keyboard)
      if (Math.abs(vv.scale - 1) > 0.01) return;
      setVvh(Math.round(vv.height));
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    on();
    vv.addEventListener('resize', on);
    vv.addEventListener('scroll', on);
    return () => {
      vv.removeEventListener('resize', on);
      vv.removeEventListener('scroll', on);
    };
  }, []);

  // One change has one Undo on screen: History lists it with its own Undo, so no band shows there and it is dropped on arriving (walk F12).
  const onHist = route.view === 'history' || route.page === 'changes';
  useEffect(() => {
    if (onHist && status) clearStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onHist]);

  // A band stays until the next save or 10 seconds.
  useEffect(() => {
    if (!status) return;
    const t = window.setTimeout(clearStatus, 10000);
    return () => window.clearTimeout(t);
  }, [status, clearStatus]);

  const badges = {
    work: state ? state.work.filter((w) => youWait(state, w)).length : 0,
    bugs: state ? toJudgeCount(state) : 0,
    decisions: state ? state.decisions.filter((d) => d.status === 'open' && !decisionAgentTurn(d)).length : 0,
  };
  const marked = route.page === 'initiative' ? 'initiatives' : route.page === 'changes' ? 'history' : route.page ? '' : route.view;
  const nav = chrome.bugNav.current;
  const back = () => goBack(hashOf(route.view === 'archive' ? 'roadmap' : route.view));
  const dock = chrome.dock;
  const slotStatus = status && !typing && !onHist ? status : null;
  const slotShown = !!dock && (!!failed || !!slotStatus || (!!dock?.reserve && !typing));
  // On a list screen (no docked bar) the band sits under the top bar, as the boards draw it; above a docked bar it has its reserved slot.
  const topBand = !dock && failed;
  const overBand = !dock && !failed && status && !typing && !onHist ? status : null;

  const chip = !ro && n > 0 && (
    <a className="pchip" href="#/history" title={`${unreadWords(n)}. The agent reads your changes with dragsilk feed; until it has, you can undo them in History.`} aria-label={`${unreadWords(n)}. Open History.`}>
      <span className="pc">
        <i className="g g-mine" aria-hidden="true" />
        <b>{n}</b>
      </span>
    </a>
  );

  const band = (st: typeof status) =>
    failed ? (
      <div className="band bad" role="alert">
        <span>
          <b>Not saved.</b> What you typed is kept.
        </span>
        <button className="lnk" type="button" data-keep disabled={!!outage} onClick={() => void (currentRetry() ?? retry)()}>
          Try again
        </button>
      </div>
    ) : st ? (
      <div className={`band ${st.kind === 'bad' ? 'bad' : 'ok'}`} role={st.kind === 'bad' ? 'alert' : 'status'}>
        <span className="bt">
          {st.lead && <b>{st.lead} </b>}
          {st.text}
        </span>
        {st.undo && !ro && (
          <button
            className="lnk"
            type="button"
            disabled={busy > 0 || !!outage}
            onClick={() => {
              const u = st.undo!;
              void undoOne(u.n).then((r) => {
                if (r && u.back) location.replace(u.back);
              });
            }}
          >
            Undo
          </button>
        )}
        {st.go && (
          <a className="lnk" href={st.go.href} onClick={() => setStatus({ ...st, keep: true })}>
            {st.go.label}
          </a>
        )}
        {st.hist && route.view !== 'history' && (
          <a className="lnk" href="#/history">
            See history
          </a>
        )}
        {(overBand || st.kind) && (
          <button className="lnk x" type="button" aria-label="Close this message" onClick={clearStatus}>
            &#215;
          </button>
        )}
      </div>
    ) : null;

  return (
    <div className="wrap phone" {...(busy > 0 ? { 'data-busy': '1' } : {})} style={vvh ? { height: vvh } : undefined}>
      <div className="app">
        <a
          className="skip"
          href="#main"
          onClick={(e) => {
            e.preventDefault();
            document.querySelector<HTMLElement>('main h1')?.focus();
          }}
        >
          Skip to the view
        </a>
        <header className="ptop" data-kind={scr.kind}>
          {scr.kind !== 'list' && (
            <button className="pb" type="button" aria-label="Back" onClick={back} data-keep>
              <Icon k="back" />
            </button>
          )}
          {scr.kind === 'list' && <div className="ptitle only">{scr.title}</div>}
          {scr.kind === 'sub' && !scr.sub && <div className="ptitle only">{scr.title}</div>}
          {(scr.kind === 'record' || (scr.kind === 'sub' && scr.sub)) && (
            <div className="ptitle">
              <b>{scr.title}</b>
              {scr.sub && <small className="nobreak">{scr.sub}</small>}
            </div>
          )}
          {scr.kind === 'bug' && (
            <>
              <div className="ptitle">
                <b>Bug</b>
                {chrome.bugLabel && <small>{chrome.bugLabel}</small>}
              </div>
              <button className="pb" type="button" aria-label="Previous bug" disabled={!nav?.canStep} onClick={() => nav?.onPrev()} data-keep>
                <Icon k="up" />
              </button>
              <button className="pb" type="button" aria-label="Next bug" disabled={!nav?.canStep} onClick={() => nav?.onNext()} data-keep>
                <Icon k="down" />
              </button>
              {chip}
            </>
          )}
          {scr.kind === 'sub' && scr.chip && chip}
          {scr.kind === 'sub' && scr.finish && (
            <button className="pfin" type="button" onClick={back} data-keep>
              Finish
            </button>
          )}
          {(scr.kind === 'list' || scr.kind === 'record') && (
            <>
              <a className="pb pb-find" href="#/jump" aria-label="Find: jump to a record">
                <Icon k="search" />
                <span className="pb-w" aria-hidden="true">
                  Find
                </span>
              </a>
              {chip}
              <a className="pb" href="#/more" aria-label="More">
                <span aria-hidden="true">&#8943;</span>
              </a>
            </>
          )}
        </header>
        <div className="top-rows">
          {outage && !ro && (
            <div className="band bad" role="alert" id="outage">
              <span>
                <b>Cannot reach the tracker.</b> Data read {hhmm(readAt)}. Nothing is saved until it is back.
              </span>
              <button className="btn" type="button" data-keep onClick={() => void refresh()}>
                Try again
              </button>
            </div>
          )}
          {!outage && live === 'lost' && !ro && (
            <div className="band warn" role="status">
              <span>
                <b>May be out of date.</b> The live connection dropped.
              </span>
              <button className="btn" type="button" data-keep onClick={() => location.reload()}>
                Reload
              </button>
            </div>
          )}
          {topBand && band(status)}
        </div>
        <main id="main" ref={mainRef} className={`main${outage ? ' stale' : ''}`} {...(outage ? { 'aria-describedby': 'outage' } : {})}>
          {children}
        </main>
        <div className="pfoot">
          {overBand && <div className="slot over">{band(overBand)}</div>}
          {slotShown && (
            <div className="slot" data-reserved={dock?.reserve ? '1' : undefined}>
              {band(slotStatus)}
            </div>
          )}
          <div className="dockhost" ref={chrome.setDockEl} />
          {scr.kind === 'list' && !dock && (
            <nav className="pbar" aria-label="Views">
              {NAV.filter((v) => v.id !== 'archive').map((v) => {
                const c = v.badge ? badges[v.badge] : 0;
                return (
                  <a key={v.id} href={hashOf(v.id)} className="pv" aria-current={marked === v.id ? 'page' : undefined}>
                    <i className={`ic ${v.ic}`} aria-hidden="true" />
                    <span className="pl">{v.short}</span>
                    {v.badge && c > 0 && (
                      <span className="pn">
                        <b>{c}</b>
                        <span className="sr"> {BADGE_WORD[v.badge]}</span>
                      </span>
                    )}
                  </a>
                );
              })}
            </nav>
          )}
        </div>
      </div>
    </div>
  );
}

