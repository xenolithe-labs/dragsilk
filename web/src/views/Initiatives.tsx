// The Initiatives tab: every initiative as one row (goal, progress, the releases its items are in, work, bugs and decisions),
// and the items in no initiative, grouped by release.
import { useState } from 'react';
import { useModel, useR3, type Model } from '../r3ctx.tsx';
import { St } from '../r3ui.tsx';
import { STATE_PLAIN, plural, placeWord, unfinished, type IniSummary, type ItemLine } from '../r3.ts';
import { useStore } from '../store.tsx';
import { scrollWithin } from '../util.ts';
import { SelBar } from './r3rows.tsx';

const FLIGHT = ['running', 'waiting', 'blocked', 'paused', 'queued'] as const;

/** One release's part of an initiative: "3 to do, 2 done". */
export const segText = (todo: number, done: number, n: number): string => (todo && done ? `${todo} to do, ${done} done` : todo ? `${todo} to do` : done ? `${done} done` : `${n} dropped`);

/** The releases an initiative's items are in, in the order the Roadmap shows them, with each release's part. */
export function perRelease(m: Model, pid: string) {
  const its = m.itemsOf(pid);
  const order = [...m.open, ...m.shelves, ...m.released];
  return order
    .map((r) => {
      const here = its.filter((i) => i.release === r.id);
      return { r, n: here.length, todo: here.filter((i) => unfinished(i.status)).length, done: here.filter((i) => i.status === 'done').length };
    })
    .filter((x) => x.n);
}

export const flightWords = (rows: { state: string; count: number }[]): string =>
  FLIGHT.map((k) => [k, rows.filter((r) => r.state === k).reduce((n, r) => n + r.count, 0)] as const)
    .filter(([, n]) => n)
    .map(([k, n]) => `${n} ${STATE_PLAIN[k]}`)
    .join(', ');

export function Initiatives() {
  const m = useModel();
  const { boards, state, ro } = useStore();
  const { open, sel, toggle } = useR3();
  const [sort, setSort] = useState<'order' | 'todo' | 'name'>('order');
  const [flightOnly, setFlightOnly] = useState(false);
  if (!boards) return <div className="r3"><div className="page"><p className="muted" role="status">Reading the tracker data...</p></div></div>;
  const all = boards.initiatives.initiatives.filter((p) => p.status !== 'dropped');
  const inFlight = (p: IniSummary): boolean => p.workByState.some((w) => FLIGHT.includes(w.state as (typeof FLIGHT)[number]) && w.count);
  const list = flightOnly ? all.filter(inFlight) : [...all];
  const todoOf = (p: IniSummary) => p.counts.planned + p.counts.inProgress;
  if (sort === 'todo') list.sort((a, b) => todoOf(b) - todoOf(a));
  if (sort === 'name') list.sort((a, b) => a.title.localeCompare(b.title));
  const loose = boards.initiatives.loose;
  const nLoose = loose.reduce((n, g) => n + g.items.length, 0);
  const inItems = all.reduce((n, p) => n + p.counts.total, 0);
  const flightRows = all.flatMap((p) => p.workByState);
  const nFlight = all.filter(inFlight).length;
  const nWork = flightRows.filter((w) => FLIGHT.includes(w.state as (typeof FLIGHT)[number])).reduce((n, w) => n + w.count, 0);
  const fw = flightWords(flightRows);
  const order = [...m.open, ...m.shelves, ...m.released].map((r) => r.id);
  const looseBy = [...loose].sort((a, b) => order.indexOf(a.release) - order.indexOf(b.release)).filter((g) => g.items.length);
  const bugsOf = (p: IniSummary): number => {
    const ids = new Set(m.itemsOf(p.id).flatMap((i) => state?.items.find((x) => x.id === i.id)?.bugs ?? []));
    return [...ids].filter((b) => state?.bugs.some((x) => x.id === b && x.status === 'open')).length;
  };
  const decsOf = (p: IniSummary): { open: number; all: number } => {
    const dids = new Set(m.itemsOf(p.id).flatMap((i) => state?.items.find((x) => x.id === i.id)?.decisions ?? []));
    const ds = (state?.decisions ?? []).filter((d) => dids.has(d.id));
    return { open: ds.filter((d) => d.status === 'open').length, all: ds.length };
  };
  const cells = (p: IniSummary) => {
    const c = p.counts;
    const todo = todoOf(p);
    const pct = c.k ? Math.round((c.done / c.k) * 100) : 0;
    const per = perRelease(m, p.id);
    const fl = FLIGHT.map((k) => [k, p.workByState.filter((w) => w.state === k).reduce((n, w) => n + w.count, 0)] as const).filter(([, n]) => n);
    const bugs = bugsOf(p);
    const decs = decsOf(p);
    return {
      prog: !c.total ? (
        <span className="none">No items yet</span>
      ) : (
        <>
          <span className="x-prog" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
          </span>
          <span className="todo">
            <b>{todo} to do</b> · {c.done} of {c.k} done
            {c.dropped ? <span className="dropn"> · {c.dropped} dropped, not counted</span> : null}
          </span>
        </>
      ),
      rels: per.length ? (
        per.map((x) => (
          <span key={x.r.id} className={`rseg${x.todo ? '' : ' alld'}${x.r.kind === 'shelf' ? ' shelf' : ''}`}>
            <span className="x-rn">{placeWord(x.r)}</span> {segText(x.todo, x.done, x.n)}
          </span>
        ))
      ) : (
        <span className="none">None</span>
      ),
      work: fl.length ? fl.map(([k, n], i) => <span key={k}>{i > 0 && <br />}<St k={k} label={`${n} ${STATE_PLAIN[k]}`} /></span>) : <span className="none">None</span>,
      hold: [bugs ? plural(bugs, 'open bug') : '', decs.open ? plural(decs.open, 'open decision') : decs.all ? `${decs.all} answered` : ''].filter(Boolean).map((t, i) => <span key={t}>{i > 0 && <br />}{t}</span>),
      none: !bugs && !decs.all,
    };
  };
  return (
    <div className="r3">
      <div className="page">
        <div className="x-ph">
          <h1 className="vh1">Initiatives</h1>
          <span className="x-grow" />
          <a className="btn quiet" href="#/history/moves">
            History
          </a>
          {!ro && (
            <button type="button" className="btn primary" onClick={() => open({ type: 'newini', items: [] })}>
              New initiative
            </button>
          )}
          <p className="lead">A group of items that reach one goal together. An initiative&apos;s items can sit in several releases.</p>
        </div>
        {all.length === 0 && (
          <p className="x-empty empty">
            No initiatives yet. Create one with New initiative, or with <span className="mono">dragsilk new initiative --title &quot;...&quot; --summary &quot;...&quot;</span>.
          </p>
        )}
        <div className="x-ph" style={{ alignItems: 'center' }}>
          <p>
            <b>{plural(all.length, 'initiative')}</b> · {inItems} items in them · {plural(nFlight, 'initiative')}, {plural(nWork, 'work item')} in flight{fw ? ` (${fw})` : ''} ·{' '}
            <a
              href="#loose"
              onClick={(e) => {
                e.preventDefault();
                const l = document.getElementById('loose');
                scrollWithin(l, 'start');
                l?.focus({ preventScroll: true });
              }}
            >
              {nLoose} items in no initiative
            </a>
          </p>
          <span className="x-grow" />
          <button type="button" className="btn small" aria-pressed={flightOnly} onClick={() => setFlightOnly(!flightOnly)}>
            With work in flight ({nFlight})
          </button>
          <span className="sub" id="sortl">
            Sort
          </span>
          <span className="seg" role="group" aria-labelledby="sortl">
            {([['order', 'Your order'], ['todo', 'Most to do'], ['name', 'Name']] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)}>
                {l}
              </button>
            ))}
          </span>
        </div>
        <div className="ilist" role="table" aria-label="Initiatives">
          <div className="ihead" role="row">
            <span role="columnheader">Initiative and goal</span>
            <span role="columnheader">Progress</span>
            <span role="columnheader">Releases its items are in</span>
            <span role="columnheader">Work on its items</span>
            <span role="columnheader">Bugs and decisions</span>
            <span role="columnheader">
              <span className="sr">Actions</span>
            </span>
          </div>
          {list.map((p) => {
            const c = cells(p);
            return (
              <div key={p.id} className="irow" role="row" data-irow={p.id}>
                <div className="iname" role="cell">
                  <a href={`#/initiative/${p.id}`}>{p.title}</a>
                  <span className="pid">{p.id}</span>
                  {p.status !== 'active' && <span className="chip"> {p.status}</span>}
                  <div className="goal">{p.goal}</div>
                </div>
                <div className="iprog" role="cell">
                  {c.prog}
                </div>
                <div className="rstrip" role="cell">
                  {c.rels}
                </div>
                <div className="iwork" role="cell">
                  <span className="pl">Work on its items: </span>
                  {c.work}
                </div>
                <div className="ihold" role="cell">
                  <span className="pl">Bugs and decisions: </span>
                  {c.none ? <span className="none">None</span> : c.hold}
                </div>
                <div className="iact" role="cell">
                  {!ro && (
                    <button type="button" className="btn small" onClick={() => open({ type: 'move', pid: p.id })}>
                      Move…<span className="sr"> {p.title} to another release</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <section className="loose" id="loose" tabIndex={-1} aria-labelledby="looseh">
          <p className="ph-only loose-back">
            <a
              className="btn quiet"
              href="#top"
              onClick={(e) => {
                e.preventDefault();
                document.getElementById('main')?.scrollTo({ top: 0 });
                document.querySelector<HTMLElement>('[data-irow] a')?.focus({ preventScroll: true });
              }}
            >
              &larr; Back to the initiatives
            </a>
          </p>
          <h2 className="x-sec-h" id="looseh">
            Items in no initiative ({nLoose})
          </h2>
          <div className="x-box list">
            {looseBy.map((g) => (
              <div key={g.release}>
                <div className="lgroup">
                  {g.release} <span className="muted">· {g.items.length}</span>
                </div>
                {g.items.map((i: ItemLine) => (
                  <div key={i.id} className="lrow">
                    {!ro && <input type="checkbox" className="cb" checked={sel.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Select ${i.id}`} />}
                    <span className="mono">{i.id}</span>
                    <span className="x-t">
                      <a href={`#/item/${i.id}`}>{i.title}</a>
                    </span>
                    <St k={i.status} />
                    {!ro && (
                      <button type="button" className="btn small" onClick={() => open({ type: 'addto', ids: [i.id] })}>
                        Add to an initiative…<span className="sr"> for {i.id}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ))}
            {!looseBy.length && (state?.items.length ?? 0) > 0 && <p className="x-empty empty">Every item is in an initiative.</p>}
          </div>
        </section>
        <SelBar />
      </div>
    </div>
  );
}
