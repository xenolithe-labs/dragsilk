// The Roadmap of round 3: releases in order, each with ONE order of entries (initiative groups and items in no initiative);
// inside a group the rows are the initiative's steps. One drag context across every release. Every drag has a button and a key twin.
import { CommentCount } from './r4comments.tsx';
import { useEffect, useRef, useState } from 'react';
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent } from '@dnd-kit/core';
import { hashOf, useRoute } from '../hash.ts';
import { usePhone } from '../phone.tsx';
import { focusRow, useModel, useR3, type Model } from '../r3ctx.tsx';
import { Sev, St } from '../r3ui.tsx';
import { REL_STATUS_WORD, plural, placeWord, type Entry, type ItemLine, type RelSummary } from '../r3.ts';
import { useStore } from '../store.tsx';
import { focusEl, scrollWithin } from '../util.ts';
import { WayBlock, AddItemForm } from './Roadmap.tsx';
import { ArchiveTail } from './Archive.tsx';
import { firstActiveRelease, wayOf } from '../derive.ts';
import { ItemRow, SelBar, rememberReturn, takeReturn, useNavKeys, useOrder } from './r3rows.tsx';
import { releaseLabel, releaseName } from '../relname.ts';

const collide: CollisionDetection = (args) => {
  // a drop zone that is scrolled out of the page area is still under the pointer when the pointer is over the top bar: only the visible page counts
  const area = document.querySelector('main')?.getBoundingClientRect();
  const at = args.pointerCoordinates;
  if (area && (!at || at.y < area.top || at.y > area.bottom || at.x < area.left || at.x > area.right)) return [];
  const hits = pointerWithin(args);
  const rows = hits.filter((h) => String(h.id).startsWith('row:'));
  if (rows.length) return [rows[0]!];
  return hits.filter((h) => String(h.id).startsWith('sec:')).slice(0, 1);
};

/** The bugs that hold a release, folded to one line on a phone (walk F15). The severity shown is the one that holds it. */
function InWay({ rid, bugs, phone }: { rid: string; bugs: { id: string; title: string; severity: string }[]; phone: boolean }) {
  if (!bugs.length) return null;
  return (
    <details className="inway" open={!phone}>
      <summary>
        In the way of {releaseLabel(rid)}: {plural(bugs.length, 'bug')}
      </summary>
      <ul>
        {bugs.map((b) => (
          <li key={b.id}>
            <Sev k={b.severity} /> <a href={hashOf('bugs', b.id)}>{b.title}</a>
          </li>
        ))}
      </ul>
    </details>
  );
}

function RowDrop({ id, rid, drag, children }: { id: string; rid: string; drag: string | null; children: React.ReactNode }) {
  // a row is a drop target of its own: dropping on it puts the dragged row before it
  const d = useDroppable({ id: `row:${id}`, data: { rid, row: id } });
  return (
    <div ref={d.setNodeRef}>
      {drag && d.isOver && drag !== id && (
        <div className="dropline">
          <span>Drop to move to {rid} here</span>
        </div>
      )}
      {children}
    </div>
  );
}

function Section({ rel, children, over, dragging, bad }: { rel: RelSummary; children: React.ReactNode; over: boolean; dragging: boolean; bad: boolean }) {
  const d = useDroppable({ id: `sec:${rel.id}`, data: { rid: rel.id } });
  return (
    <section ref={d.setNodeRef} className={`x-rel${rel.kind === 'shelf' ? ' shelf' : ''}${dragging && over ? (bad ? ' drop-bad' : ' drop-ok') : ''}`} id={`rel-${rel.id}`} data-rel={rel.id} aria-labelledby={`h-${rel.id}`}>
      {children}
    </section>
  );
}

export function RoadmapR3() {
  const m = useModel();
  const { ro, state, status, setStatus, write, busy } = useStore();
  const [adding, setAdding] = useState(false);
  const { open, sel, toggle, reorder, setReorder } = useR3();
  const route = useRoute();
  const phone = usePhone();
  const order = useOrder();
  const [activeKey, setActiveKey] = useState('');
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ rid: string; row: string | null } | null>(null);
  const [relOpen, setRelOpen] = useState(false);
  const mainRef = useRef<HTMLDivElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const flash = new Set(status?.flash ?? []);

  // roving Tab stop: the row last focused, else the first row of the page
  useEffect(() => {
    const on = (e: Event) => {
      const r = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-row]');
      if (r) setActiveKey(`${r.dataset['ctx']}:${r.dataset['row']}`);
    };
    document.addEventListener('focusin', on);
    document.addEventListener('r3-activate', on, true);
    return () => {
      document.removeEventListener('focusin', on);
      document.removeEventListener('r3-activate', on, true);
    };
  }, []);

  // arriving: Show them / Show 0.7.1 / Show 0.8.1, and Back from an item page to the row it came from
  const want = route.q['item'] ?? '';
  const relWant = route.q['rel'] ?? '';
  const releasedWant = route.q['released'] ?? '';
  const nonce = route.q['n'] ?? '';
  const done = useRef('');
  useEffect(() => {
    if (!m.ready) return;
    const key = `${want}|${relWant}|${releasedWant}|${nonce}`;
    if (done.current === key) return;
    done.current = key;
    if (releasedWant) {
      setRelOpen(true);
      let t = 0;
      const land = () => {
        const el = document.getElementById(`relr-${releasedWant}`);
        if (el) {
          scrollWithin(el, 'center');
          el.focus({ preventScroll: true });
        } else if (t++ < 25) window.setTimeout(land, 60);
      };
      window.setTimeout(land, 60);
    } else if (want) {
      focusRow(want);
    } else if (relWant) {
      window.setTimeout(() => {
        const h = document.querySelector<HTMLElement>(`[data-relh="${CSS.escape(relWant)}"]`);
        if (h) {
          scrollWithin(h.closest('section'), 'start');
          h.focus({ preventScroll: true });
        }
      }, 80);
    } else {
      const back = takeReturn('rm');
      if (back) focusRow(back);
    }
  }, [m.ready, want, relWant, releasedWant, nonce]);

  // one Tab stop per release list: the row last focused in it, else its first row
  const tabKeyIn = (rid: string): string => {
    const ids = m.itemsIn(rid).map((i) => `rm:${i.id}`);
    return activeKey && ids.includes(activeKey) ? activeKey : (ids[0] ?? '');
  };

  const openMove = (id: string) => open({ type: 'move', ids: [id] });
  const rowOrder = (id: string, dir: -1 | 1) => {
    const it = m.item(id);
    if (!it?.release) return;
    if (it.initiative) {
      const group = m.itemsIn(it.release).filter((x) => x.initiative === it.initiative);
      void order.step(id, dir, group, it.release).then((ok) => ok && focusRow(id));
    } else void order.entry(it.release, id, dir, id).then((ok) => ok && focusRow(id));
  };
  const onKey = useNavKeys({
    ro,
    onAlt: (el, dir) => {
      if (el.dataset['row']) rowOrder(el.dataset['row'], dir);
      else if (el.dataset['grp']) {
        const [rid, pid] = el.dataset['grp'].split('|');
        if (pid) void order.entry(rid!, pid, dir, m.ini(pid)?.title ?? pid).then((ok) => ok && window.setTimeout(() => document.querySelector<HTMLElement>(`[data-grp="${CSS.escape(el.dataset['grp']!)}"]`)?.focus(), 80));
      }
    },
    onM: (el) => {
      const row = el.dataset['row'];
      if (row) open({ type: 'move', ids: sel.has(row) && sel.size > 1 ? [...sel] : [row] });
      else if (el.dataset['grp']) {
        const [rid, pid] = el.dataset['grp'].split('|');
        if (pid) open({ type: 'move', pid, from: rid });
        else setStatus({ kind: 'bad', lead: 'Nothing to move as a group:', text: 'these items are in no initiative. Press M on one of the rows.', seq: Date.now() });
      }
    },
    onSpace: (el) => toggle(el.dataset['row']!),
    onOpen: (el) => {
      if (el.dataset['grp']) {
        const pid = el.dataset['grp'].split('|')[1];
        if (pid) location.hash = `#/initiative/${pid}`;
        return;
      }
      rememberReturn('rm', el.dataset['row']!);
      location.hash = `#/item/${el.dataset['row']}`;
    },
  });

  /* ---- drag ---- */
  const dragItem = drag ? m.item(drag) : undefined;
  const target = (ev: { over: DragOverEvent['over'] }): { rid: string; row: string | null } | null => {
    const o = ev.over;
    if (!o) return null;
    const rid = String(o.data.current?.['rid'] ?? '');
    return rid ? { rid, row: (o.data.current?.['row'] as string) ?? null } : null;
  };
  const refuse = (text: string) => setStatus({ kind: 'bad', lead: 'Not moved:', text, hist: false, seq: Date.now() });
  const end = async (ev: DragEndEvent) => {
    const id = String(ev.active.id);
    setDrag(null);
    setOver(null);
    const it = m.item(id);
    if (!it?.release) return;
    const t = target(ev);
    const stays = `${id} stays in ${it.release}.`;
    if (!t) return refuse(`drop the row on a release or between rows. ${stays}`);
    if (t.rid === '__released') return refuse(`released releases take no new work. ${stays}`);
    const r = m.rel(t.rid);
    if (!r || r.status === 'released') return refuse(`${t.rid} is released and takes no new work. ${stays}`);
    const row = t.row && t.row !== id ? m.item(t.row) : undefined;
    if (t.rid === it.release) {
      if (!row) return refuse(`${id} is already in ${t.rid}. Drop it between rows to change its place. ${stays}`);
      if (it.initiative) {
        if (row.initiative === it.initiative) {
          const whole = m.itemsOf(it.initiative);
          const from = whole.findIndex((x) => x.id === id);
          const to = whole.findIndex((x) => x.id === row.id);
          const before = from < to ? (whole[to + 1]?.id ?? null) : row.id; // dropped below the row: after it
          const ok = await write('initiativeStepMove', { id, before }, () => ({ lead: `${id} moved`, text: ` inside ${t.rid}, in ${m.ini(it.initiative)?.title ?? ''}.`, hist: true, flash: [id] }));
          if (!ok.ok) refuse(ok.message);
          else focusRow(id);
          return;
        }
        return refuse(`${id} is a step of ${m.ini(it.initiative)?.title}, so its place is set by that initiative. Drop it on a row of the same initiative, or use Group up and Group down for the whole group. ${stays}`);
      }
      const es = m.entriesOf(t.rid);
      const k = es.findIndex((e) => e.id === id);
      const k2 = es.findIndex((e) => e.items.some((x) => x.id === row.id));
      const before = k < k2 ? (es[k2 + 1]?.id ?? null) : es[k2]?.id;
      const ok = await write('releaseGroupMove', { release: t.rid, entry: id, before: before ?? null }, () => ({ lead: `${id} moved`, text: ` inside ${t.rid}.`, hist: true, flash: [id] }));
      if (!ok.ok) refuse(ok.message);
      else focusRow(id);
      return;
    }
    // another release: the same write as the Move dialog, with the row dropped on as the place
    const ok = await write('moveItems', { ids: [id], release: t.rid, expect: [{ id, release: it.release }], before: row?.id ?? null }, () => ({
      lead: `Moved ${id} to ${t.rid}.`,
      text: it.initiative ? `It stays in ${m.ini(it.initiative)?.title}.` : '',
      hist: true,
      flash: [id],
      go: { label: 'Show them', href: hashOf('roadmap', '', { item: id, n: String(Date.now()) }) },
    }));
    if (!ok.ok) refuse(ok.message);
    else focusRow(id);
  };

  const rm = (rid: string) => m.rel(rid);
  const sectionBad = (rid: string) => rm(rid)?.status === 'released' || rid === '__released';
  const relSection = (r: RelSummary) => {
    const es = m.entriesOf(r.id);
    const its = m.itemsIn(r.id);
    const done = its.filter((i) => i.status === 'done').length;
    const shelf = r.kind === 'shelf';
    const multi = es.length > 1;
    const loose0 = es.findIndex((e) => e.kind === 'item');
    return (
      <Section key={r.id} rel={r} over={over?.rid === r.id} dragging={!!drag} bad={false}>
        <div
          className="relh"
          data-relh={r.id}
          tabIndex={0}
          role="group"
          aria-label={`${shelf ? 'Shelf ' : ''}${releaseLabel(r.id)} ${r.title ?? ''}, ${shelf ? 'shelf' : REL_STATUS_WORD[r.status]}, ${done} of ${its.length} done`}
        >
          <h2 id={`h-${r.id}`}>
            <span className="x-rid">{shelf ? releaseLabel(r.id) : releaseName(r.id)}</span>
            {!(shelf && (r.title ?? '').toLowerCase() === releaseName(r.id)) && <span className="x-rt">{r.title}</span>}
          </h2>
          {!shelf && <St k={r.status === 'in-progress' ? 'in-progress' : 'planned'} label={REL_STATUS_WORD[r.status]} />}
          <span className="x-cnt">
            {done} of {its.length} done
          </span>
          <CommentCount id={r.id} paren />
          {!ro && (
            <button type="button" className="btn small ph-only" aria-pressed={reorder} onClick={() => setReorder(!reorder)}>
              {reorder ? 'Finish' : 'Reorder'}
              <span className="sr"> the order in {r.id}</span>
            </button>
          )}
          {!ro && (
            <button type="button" className="btn small" onClick={() => open({ type: 'release', mode: 'edit', rid: r.id })}>
              Edit<span className="sr"> {releaseLabel(r.id)}: title, note, status</span>
            </button>
          )}
          {!ro && !shelf && (
            <button type="button" className="btn small" onClick={() => open({ type: 'close', rid: r.id })}>
              Mark released…<span className="sr"> {releaseLabel(r.id)}: move its unfinished items, then close it</span>
            </button>
          )}
        </div>
        {r.note && <p className="rnote">{r.note}</p>}
        {!shelf && <InWay rid={r.id} bugs={m.holding(r.id)} phone={phone || (typeof window !== "undefined" && window.innerWidth <= 640)} />}
        <div className="rl">
          {es.map((e, gi) => {
            if (e.kind === 'item') {
              const it = e.items[0]!;
              return (
                <div key={e.id}>
                  {gi === loose0 && (
                    <div className="loosel" aria-hidden="true">
                      In no initiative
                    </div>
                  )}
                  <RowDrop id={it.id} rid={r.id} drag={drag}>
                  <ItemRow item={it} ctx="rm" active={tabKeyIn(r.id) === `rm:${it.id}`} flash={flash.has(it.id)} drag={!phone} ro={ro} onOrder={rowOrder} onMove={openMove} />
                  </RowDrop>
                </div>
              );
            }
            const whole = m.itemsOf(e.id);
            const all = whole.length;
            const rank = (id: string) => whole.findIndex((x) => x.id === id) + 1;
            return (
              <div key={e.id}>
                <div
                  className="x-grp"
                  data-grp={`${r.id}|${e.id}`}
                  tabIndex={0}
                  role="group"
                  aria-label={`${e.title} in ${r.id}, ${e.items.length} ${e.items.length === 1 ? 'item' : 'items'}`}
                >
                  <span className="gn">
                    <a href={`#/initiative/${e.id}`} tabIndex={-1}>
                      {e.title}
                    </a>{' '}
                    <span className="muted" style={{ fontWeight: 400 }}>
                      · {plural(e.items.length, 'item')}
                      {all > e.items.length ? `, ${e.items.length === 1 ? 'step' : 'steps'} ${e.items.map((i) => rank(i.id)).join(', ')} of ${all}` : ''}
                    </span>
                  </span>
                  {!ro && multi && (
                    <>
                      <button type="button" className="btn small quiet ord" tabIndex={-1} onClick={() => void order.entry(r.id, e.id, -1, e.title)}>
                        <span aria-hidden="true">&#8593; </span>Group up<span className="sr"> {e.title} in {r.id}</span>
                      </button>
                      <button type="button" className="btn small quiet ord" tabIndex={-1} onClick={() => void order.entry(r.id, e.id, 1, e.title)}>
                        <span aria-hidden="true">&#8595; </span>Group down<span className="sr"> {e.title} in {r.id}</span>
                      </button>
                    </>
                  )}
                  {!ro && (
                    <button type="button" className="btn small" tabIndex={-1} onClick={() => open({ type: 'move', pid: e.id, from: r.id })}>
                      Move initiative…<span className="sr"> {e.title}: its items in {r.id}, to another release</span>
                    </button>
                  )}
                </div>
                {e.items.map((i) => (
                  <RowDrop key={i.id} id={i.id} rid={r.id} drag={drag}>
                    <ItemRow item={i} ctx="rm" num={rank(i.id)} total={all} active={tabKeyIn(r.id) === `rm:${i.id}`} flash={flash.has(i.id)} drag={!phone} ro={ro} onOrder={rowOrder} onMove={openMove} />
                  </RowDrop>
                ))}
              </div>
            );
          })}
          {es.length === 0 && <p className="x-empty empty" style={{ padding: '10px 12px' }}>No items. Move items here with Move… on any row, or drop a row here.</p>}
        </div>
      </Section>
    );
  };

  if (!m.ready) return <div className="r3"><div className="page"><p className="muted" role="status">Reading the tracker data...</p></div></div>;
  const jumps = [...m.open, ...m.shelves];
  const released = m.released;
  // no project and no release yet: say what this page is and what fills it, instead of a bar of nothing and the keys
  const empty = jumps.length === 0 && released.length === 0;
  if (empty)
    return (
      <div className="r3">
        <div className="page">
          <div className="x-ph">
            <h1 className="vh1">Roadmap</h1>
            <span className="x-grow" />
            <a className="btn quiet" href="#/history/moves">
              History
            </a>
          </div>
          <div className="x-box" style={{ padding: 16 }}>
            <p className="lead">The Roadmap lists the work of your projects by release: the items to build, in the order you want them. It is empty because no project is set up yet.</p>
            <p>
              To try it with made-up data, run <code className="mono">pnpm sample:load</code>. To use your own repository, run <code className="mono">pnpm project:init &lt;folder&gt;</code>.
            </p>
          </div>
        </div>
      </div>
    );
  return (
    <div className="r3">
      <div className="page">
        <div className="x-ph">
          <h1 className="vh1">Roadmap</h1>
          <span className="x-grow" />
          <a className="btn quiet" href="#/history/moves">
            History
          </a>
          {!ro && (
            <>
              <button type="button" className="btn" aria-expanded={adding} onClick={() => setAdding(!adding)}>
                Add an item
              </button>
              <button type="button" className="btn" onClick={() => open({ type: 'release', mode: 'new' })}>
                New release
              </button>
              <button type="button" className="btn" onClick={() => open({ type: 'relorder' })}>
                Release order…
              </button>
            </>
          )}
          <p className="keyline">
            By keyboard: Tab reaches one row in each release, then the arrows move between rows and headers (right arrow on a group header reaches its buttons). <kbd>Option</kbd> (<kbd>Alt</kbd>)+arrows reorder, <kbd>M</kbd> moves, <kbd>Space</kbd> ticks, <kbd>Enter</kbd> opens, <kbd>Z</kbd> undoes your last change.
          </p>
          <p className="lead">Releases in order, then the ones already released, then the shelves. Each release has one order of initiative groups and items in no initiative; inside a group, the rows are the initiative&apos;s steps.</p>
        </div>
        {adding && !ro && state && (
          <div className="x-box addrow-top" style={{ marginBottom: 12 }}>
            <AddItemForm
              releases={state.releases.filter((r) => r.status !== 'released')}
              release={firstActiveRelease(state.releases)?.id ?? m.open[0]?.id ?? ''}
              onDone={(id) => {
                setAdding(false);
                if (id) location.hash = hashOf('roadmap', '', { item: id, n: String(Date.now()) });
              }}
            />
          </div>
        )}
        <nav
          className="jumpnav"
          id="jumpnav"
          tabIndex={-1}
          aria-label="Jump to a release"
          onKeyDown={(e) => {
            // Tab goes from release to release; the arrows also reach the initiative groups of a release
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            const links = [...e.currentTarget.querySelectorAll<HTMLElement>('a')].filter((x) => x.offsetParent !== null);
            const n = links[links.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowRight' ? 1 : -1)];
            if (n) {
              e.preventDefault();
              n.focus();
            }
          }}
        >
          <span className="lab">Jump to a release</span>
          <span className="sr">Tab goes from release to release; the right arrow also reaches the initiative groups of a release.</span>
          {jumps.map((r) => (
            <span key={r.id} className="jgrp">
              <a
                href={`#rel-${r.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  const sec = document.getElementById(`rel-${r.id}`);
                  const h = sec?.querySelector<HTMLElement>('[data-relh]');
                  scrollWithin(sec, 'start');
                  h?.focus({ preventScroll: true });
                }}
              >
                <span className="mono">{placeWord(r)}</span> <span className="muted">{m.itemsIn(r.id).length}</span>
              </a>
              {m.entriesOf(r.id).filter((e) => e.kind === 'group').map((e) => (
                <a
                  key={e.id}
                  className="gj"
                  tabIndex={-1}
                  href={`#rel-${r.id}`}
                  onClick={(ev) => {
                    ev.preventDefault();
                    const h = document.querySelector<HTMLElement>(`[data-grp="${CSS.escape(`${r.id}|${e.id}`)}"]`);
                    scrollWithin(h, 'start');
                    h?.focus({ preventScroll: true });
                  }}
                >
                  <span className="sr">{r.id}: </span>
                  {e.title}
                </a>
              ))}
            </span>
          ))}
        </nav>
        {state && firstActiveRelease(state.releases) && <WayBlock way={wayOf(state, firstActiveRelease(state.releases)!.id)} s={state} />}
        <div className="x-rm">
          <DndContext
            sensors={sensors}
            collisionDetection={collide}
            onDragStart={(e) => setDrag(String(e.active.id))}
            onDragOver={(e) => setOver(target(e))}
            onDragCancel={() => {
              setDrag(null);
              setOver(null);
            }}
            onDragEnd={(e) => void end(e)}
          >
            <div className="rows-list" ref={mainRef} onKeyDown={onKey} data-nav>
              {m.open.map(relSection)}
              {released.length > 0 && <ReleasedFold released={released} open={relOpen} setOpen={setRelOpen} over={drag ? over?.rid === '__released' : false} dragging={!!drag} items={(id) => m.itemsIn(id).length} />}
              {m.shelves.map(relSection)}
            </div>
            <DragOverlay dropAnimation={null}>
              {dragItem && (
                <div className="r3">
                  <div className="ghost" style={{ position: 'static' }}>
                    <span className="grip" />
                    <span className="mono">{dragItem.id}</span> {dragItem.title}
                    {over && (
                      <span className={`droptag${sectionBad(over.rid) ? ' x-bad' : ''}`}>{sectionBad(over.rid) ? `${over.rid === '__released' ? 'released releases' : over.rid} take no new work: cannot drop here` : `to ${over.rid}`}</span>
                    )}
                  </div>
                </div>
              )}
            </DragOverlay>
          </DndContext>
          <aside className="x-side" aria-label="Keys and drag">
            <h2>Keys, on a focused row or header</h2>
            <ul className="x-keys">
              <li>
                <span className="kc">
                  <kbd>&#8593;</kbd>
                  <kbd>&#8595;</kbd>
                </span>
                <span>next or previous row or header</span>
              </li>
              <li>
                <span className="kc">
                  <kbd>Option</kbd>
                  <span>(</span>
                  <kbd>Alt</kbd>
                  <span>)+</span>
                  <kbd>&#8593;</kbd>
                  <kbd>&#8595;</kbd>
                </span>
                <span>move the row, or the group on its header</span>
              </li>
              <li>
                <span className="kc">
                  <kbd>&#8594;</kbd>
                  <kbd>&#8592;</kbd>
                </span>
                <span>on a group header: its buttons</span>
              </li>
              <li>
                <span className="kc">
                  <kbd>M</kbd>
                </span>
                <span>move to another release; on a group header, the initiative&apos;s items in this release</span>
              </li>
              <li>
                <span className="kc">
                  <kbd>Space</kbd>
                </span>
                <span>tick the row</span>
              </li>
              <li>
                <span className="kc">
                  <kbd>Enter</kbd>
                </span>
                <span>open the item, or the initiative of a group</span>
              </li>
              <li>
                <span className="kc">
                  <kbd>Esc</kbd>
                </span>
                <span>back, on an item page</span>
              </li>
              <li>
                <span className="kc">
                  <kbd>Z</kbd>
                </span>
                <span>undo your last change</span>
              </li>
            </ul>
            <p className="muted">Tab to a row, or press Tab once from the top of the page for &quot;Jump to a release&quot;.</p>
            <h2>One order</h2>
            <p className="muted">The rows of a group are the initiative&apos;s steps, numbered as on its page. Moving a row in a group changes the steps; Group up and Group down move the whole group in this release.</p>
            <h2>Drag</h2>
            <p className="muted">Drag a row onto another release, or between rows. Every drag has a button: Move…, and the arrows.</p>
          </aside>
        </div>
        {state && (
          <ArchiveTail
            kind="dec-item-work"
            parts={[
              { n: state.items.filter((i) => i.archived).length, what: state.items.filter((i) => i.archived).length === 1 ? 'done item' : 'done items' },
              { n: state.releases.filter((r) => r.status === 'released').length, what: state.releases.filter((r) => r.status === 'released').length === 1 ? 'released release' : 'released releases' },
            ]}
          />
        )}
        <SelBar />
        {busy > 0 && <span className="sr" role="status">Saving</span>}
      </div>
    </div>
  );
}

function ReleasedFold({ released, open, setOpen, over, dragging, items }: { released: RelSummary[]; open: boolean; setOpen: (o: boolean) => void; over: boolean; dragging: boolean; items: (id: string) => number }) {
  const d = useDroppable({ id: 'sec:__released', data: { rid: '__released' } });
  return (
    <details
      ref={d.setNodeRef as unknown as React.Ref<HTMLDetailsElement>}
      className={`x-rel released${dragging && over ? ' drop-bad' : ''}`}
      data-rel="__released"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        <span className="shw" aria-hidden="true">
          <span className="s-show">Show</span>
          <span className="s-hide">Hide</span>
        </span>{' '}
        Released ({released.length}): {released.map((r) => r.id).join(', ')} <span className="muted" style={{ fontWeight: 400 }}>· marked released, they take no new work</span>
      </summary>
      {released.map((r) => (
        <div key={r.id} className="x-row" id={`relr-${r.id}`} data-rel={r.id} tabIndex={-1}>
          <span className="mono">
            <b>{r.id}</b>
          </span>
          <span className="x-t">
            {r.title} <span className="muted">{r.note}</span>
          </span>
          <St k="done" label="Released" />
          <span className="muted">{plural(items(r.id), 'item')}</span>
        </div>
      ))}
    </details>
  );
}

export type { Entry, ItemLine, Model };
export { focusEl };
