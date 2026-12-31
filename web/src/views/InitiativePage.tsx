// An initiative's page (`#/initiative/P-004`): goal, status, progress, its steps in order (one order, shared with the Roadmap),
// where its items are, the work on them, the decisions about them, the bugs they cover, and its history.
import { useEffect } from 'react';
import { goBack, hashOf, useRoute } from '../hash.ts';
import { stageWord } from '../derive.ts';
import { focusRow, useModel, useR3 } from '../r3ctx.tsx';
import { Sev, St } from '../r3ui.tsx';
import { loadInitiative, dayWord, hhmm, placeWord, STATE_WORD, type HistoryRow } from '../r3.ts';
import { useRecordBody, useStore } from '../store.tsx';
import { RecordCodeSection } from './r4code.tsx';
import { FeaturesLine } from './r4features.tsx';
import { ResearchSection } from './r4research.tsx';
import { ExtractedSection } from './Extracted.tsx';
import { CommentsBlock } from './r4comments.tsx';
import { flightWords, perRelease, segText } from './Initiatives.tsx';
import { ItemRow, SelBar, rememberReturn, takeReturn, useActiveRow, useNavKeys, useOrder } from './r3rows.tsx';
import { ContextSection } from './r5context.tsx';
import { RelScope, releaseIn, soleProject, useShortText } from '../relname.ts';

const fetchIni = (id: string) => loadInitiative(id);

export function HistList({ rows }: { rows: HistoryRow[] }) {
  const short = useShortText();
  if (!rows.length) return <p className="x-empty empty">No moves or changes yet. Moves you make are listed with their time, and so is an undo.</p>;
  return (
    <ul className="x-hist hist">
      {rows.map((c) => (
        <li key={c.id}>
          <span className="when">{`${dayWord(c.at).startsWith('Today') ? '' : `${dayWord(c.at)} `}${hhmm(c.at)}`}</span>
          <span>
            <b>{c.by === 'owner' ? 'You' : c.by}</b>
            {c.device ? ` (made on ${c.device})` : ''}: {short(c.summary.replace(/^owner /, ''))}
            {c.undone ? <span className="muted"> (undone)</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function InitiativePage() {
  const route = useRoute();
  const id = route.id;
  const m = useModel();
  const { ro, write, status } = useStore();
  const { open, sel, toggle, reorder, setReorder } = useR3();
  const order = useOrder();
  const { data: d, error, loading } = useRecordBody(id, fetchIni);
  const [active] = useActiveRow('[data-row]');
  const flash = new Set(status?.flash ?? []);

  // Back from an item page: focus the step it was opened from
  useEffect(() => {
    if (!m.ready) return;
    const back = takeReturn('steps');
    if (back) focusRow(back);
  }, [m.ready, id]);

  const onKey = useNavKeys({
    ro,
    steps: true,
    onAlt: (el, dir) => {
      const row = el.dataset['row'];
      if (row) void order.step(row, dir, null, null).then((ok) => ok && focusRow(row));
    },
    onM: (el) => {
      const row = el.dataset['row'];
      if (row) open({ type: 'move', ids: sel.has(row) && sel.size > 1 ? [...sel] : [row] });
    },
    onSpace: (el) => toggle(el.dataset['row']!),
    onOpen: (el) => {
      rememberReturn('steps', el.dataset['row']!);
      location.hash = `#/item/${el.dataset['row']}`;
    },
  });

  if (error || (!loading && !d)) {
    return (
      <div className="r3">
        <div className="page">
          <p>
            This initiative does not exist (any more). <a href="#/initiatives">All initiatives</a>
          </p>
        </div>
      </div>
    );
  }
  if (!d || !m.ready) {
    return (
      <div className="r3">
        <div className="page">
          <p className="muted" role="status">
            Reading the tracker data...
          </p>
        </div>
      </div>
    );
  }
  const p = d.initiative;
  const c = p.counts;
  const steps = m.itemsOf(p.id);
  const per = perRelease(m, p.id);
  // an initiative whose items are all in one project names its releases by version
  const scope = soleProject(per.map((x) => x.r.id));
  const placeOf = (r: Parameters<typeof placeWord>[0]): string => (typeof r === 'object' && r?.kind === 'shelf' ? `Shelf: ${releaseIn(r.id, scope)}` : releaseIn(typeof r === 'string' ? r : (r?.id ?? ''), scope));
  const todo = c.planned + c.inProgress;
  const firstKey = steps[0] ? `steps:${steps[0].id}` : '';
  const tabKey = active && steps.some((s) => `steps:${s.id}` === active) ? active : firstKey;
  const takeOut = async (itemId: string) => {
    const r = await write('setItemInitiative', { id: itemId, initiative: null, before: null }, () => ({ lead: `${itemId} is in no initiative now.`, text: ` It stays in ${m.item(itemId)?.release}.`, hist: true, flash: [itemId] }));
    if (!r.ok) order.bad(r.message, '');
  };
  const setStatus = async (v: string) => {
    const r = await write('editInitiative', { id: p.id, status: v }, () => ({ lead: `${p.title} is ${v} now.`, text: '', hist: true }));
    if (!r.ok) order.bad(r.message, '');
  };
  const workLines = d.work;
  return (
    <RelScope.Provider value={scope}>
    <div className="r3">
      <div className="page">
        <a
          className="back btn quiet small"
          href="#/initiatives"
          onClick={(e) => {
            e.preventDefault();
            goBack('#/initiatives');
          }}
        >
          &#8592; Initiatives
        </a>
        <div className="x-ph">
          <h1>
            {p.title} <span className="mono muted">{p.id}</span>
          </h1>
          <span className="x-grow" />
          {!ro && (
            <button type="button" className="btn small" onClick={() => open({ type: 'editini', pid: p.id })}>
              Edit name and goal
            </button>
          )}
        </div>
        <p style={{ margin: '-4px 0 12px', color: 'var(--text-2)' }}>{p.goal}</p>
        <ContextSection id={p.id} locked={ro} />
        <div className="x-box sum">
          <dl>
            <dt>Status</dt>
            <dd>
              {ro ? (
                p.status
              ) : (
                <>
                  <label className="sr" htmlFor="inistatus">
                    Status
                  </label>
                  <select id="inistatus" className="field" value={p.status} onChange={(e) => void setStatus(e.target.value)}>
                    {['active', 'paused', 'done', 'dropped'].map((k) => (
                      <option key={k} value={k}>
                        {k[0]!.toUpperCase() + k.slice(1)}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </dd>
          </dl>
          <dl>
            <dt>Progress</dt>
            <dd>{c.total ? `${c.done} of ${c.k} done, ${todo} to do${c.dropped ? ` (${c.dropped} dropped, not counted)` : ''}` : 'No items yet'}</dd>
          </dl>
          <dl>
            <dt>Releases</dt>
            <dd>{per.length ? per.map((x) => `${placeOf(x.r)} (${segText(x.todo, x.done, x.n)})`).join(' · ') : 'No items yet'}</dd>
          </dl>
          <dl>
            <dt>Work on its items</dt>
            <dd>{flightWords(p.workByState) || 'None'}</dd>
          </dl>
        </div>
        {!ro && (
          <div className="x-ph">
            <button type="button" className="btn primary" onClick={() => open({ type: 'move', pid: p.id })}>
              Move this initiative to a release…
            </button>
            <button type="button" className="btn" onClick={() => open({ type: 'additem', pid: p.id })}>
              Add an item
            </button>
          </div>
        )}
        <h2 className="x-sec-h">Steps, in order ({steps.length})</h2>
        {!ro && steps.length > 1 && (
          <p className="ph-only" style={{ margin: '0 0 8px' }}>
            <button type="button" className="btn small" aria-pressed={reorder} onClick={() => setReorder(!reorder)}>
              {reorder ? 'Finish' : 'Reorder the steps'}
            </button>
          </p>
        )}
        <p className="hint keyshow" style={{ margin: '-4px 0 6px' }}>
          One order: the Roadmap shows these steps in this order, with the same numbers, in each release&apos;s group. Keys: <kbd>&#8593;</kbd> <kbd>&#8595;</kbd> choose a step · <kbd>Alt</kbd>+<kbd>&#8593;</kbd>/<kbd>&#8595;</kbd> move it · <kbd>M</kbd> move to a release ·{' '}
          <kbd>Space</kbd> select
        </p>
        <div className="x-box steps rows-list" onKeyDown={onKey} data-nav>
          {steps.map((i, k) => (
            <ItemRow
              key={i.id}
              item={i}
              ctx="steps"
              num={k + 1}
              total={steps.length}
              active={tabKey === `steps:${i.id}`}
              flash={flash.has(i.id)}
              ro={ro}
              onOrder={(x, dir) => void order.step(x, dir, null, null).then((ok) => ok && focusRow(x))}
              onMove={(x) => open({ type: 'move', ids: [x] })}
              onTakeOut={(x) => void takeOut(x)}
            />
          ))}
          {!steps.length && (
            <p className="x-empty empty" style={{ padding: 12 }}>
              No items yet. Add an item, or tick items on the Roadmap or the Initiatives tab and use &quot;Add to an initiative…&quot;.
            </p>
          )}
        </div>
        <div className="x-two">
          <section>
            <h2 className="x-sec-h">Where its items are</h2>
            <ul className="byrel">
              {per.map((x) => (
                <li key={x.r.id}>
                  <b className="mono">{placeOf(x.r)}</b> <span className="muted">({segText(x.todo, x.done, x.n)})</span>
                  <br />
                  {steps
                    .filter((i) => i.release === x.r.id)
                    .map((i) => (
                      <span key={i.id}>
                        <a href={`#/item/${i.id}`}>{i.id}</a> {i.title}
                        <br />
                      </span>
                    ))}
                </li>
              ))}
              {!per.length && <li className="x-empty empty">No items.</li>}
            </ul>
          </section>
          <section>
            <h2 className="x-sec-h">Work on its items</h2>
            <ul className="byrel">
              {workLines.map((w) => (
                <li key={w.id}>
                  <a href={hashOf('work', w.id)}>{w.id}</a> · {stageWord(w.stage)} · <St k={w.state} label={STATE_WORD[w.state] ?? w.state} />
                  <br />
                  <span className="muted">
                    builds {w.item}, so it is in {releaseIn(w.release ?? m.item(w.item ?? '')?.release ?? '', scope)}
                  </span>
                </li>
              ))}
              {!workLines.length && <li className="x-empty empty">No work yet.</li>}
            </ul>
          </section>
        </div>
        <div className="x-two">
          <section>
            <h2 className="x-sec-h">Decisions about its items</h2>
            <ul className="byrel">
              {d.decisions.map((x) => (
                <li key={x.id}>
                  <a href={hashOf('decisions', x.id)}>{x.id}</a> {x.title} <span className="muted">({x.status})</span>
                </li>
              ))}
              {!d.decisions.length && <li className="x-empty empty">No decisions.</li>}
            </ul>
          </section>
          <section>
            <h2 className="x-sec-h">Bugs its items cover</h2>
            <ul className="byrel">
              {d.covers.map((b) => (
                <li key={b.id}>
                  <Sev k={b.severity} /> <a href={hashOf('bugs', b.id)}>{b.title}</a>
                </li>
              ))}
              {!d.covers.length && <li className="x-empty empty">No bugs.</li>}
            </ul>
          </section>
        </div>
        <div style={{ marginTop: 'var(--sp-5)' }}>
          <CommentsBlock id={p.id} kind="initiative" name={p.title} anchor="ini-cm" />
        </div>
        <RecordCodeSection id={p.id} kind="initiative" readonly={ro} />
        <FeaturesLine id={p.id} />
        <ResearchSection id={p.id} kind="initiative" name={p.title} />
        <ExtractedSection id={p.id} />
        <h2 className="x-sec-h">History</h2>
        <HistList rows={d.history} />
        <p className="hint">
          <a href="#/history">All history</a>: every change in the tracker, newest first.
        </p>
        <SelBar pid={p.id} />
      </div>
    </div>
    </RelScope.Provider>
  );
}
