// History: every owner change, newest first, under day headings. Undo while the agent has not read a change; after that
// "Move back…" (a move) or "Reopen…" (a release marked released) makes a new change the agent sees. An undone change stays, marked.
import { Fragment, useState } from 'react';
import { useRoute } from '../hash.ts';
import { useModel, useR3 } from '../r3ctx.tsx';
import { dayWord, hhmm, plural, type HistoryRow } from '../r3.ts';
import { useStore } from '../store.tsx';
import { useUndo } from '../undo.ts';
import { Dlg } from '../r3ui.tsx';
import { whyNotUndo } from '../derive.ts';
import type { Change } from '../../../src/lib/types.ts';

export default function History() {
  const route = useRoute();
  const m = useModel();
  const { history, ro, busy } = useStore();
  const { open } = useR3();
  const { undoOne, undoAll } = useUndo();
  const [undoing, setUndoing] = useState<number | null>(null);
  const [ask, setAsk] = useState(false);
  const [all, setAll] = useState(false);
  const undo = async (n: number) => {
    setUndoing(n);
    try {
      await undoOne(n);
    } finally {
      setUndoing(null);
    }
  };
  const moves = route.id === 'moves';
  const list = history.filter((c) => !moves || c.isMove);
  const nUndo = history.filter((c) => c.canUndo).length;
  const unread = history.filter((c) => !c.acknowledged).length;
  // the undo row of an undone change: the first later undo row whose words name the same thing
  const undoneAt = (c: HistoryRow): string => {
    const u = c.ownerN == null ? undefined : history.filter((x) => x.isUndo && x.n > c.n && x.undoesOwnerN === c.ownerN).sort((a, b) => a.n - b.n)[0];
    return u ? hhmm(u.at) : '';
  };
  const movesText = (c: HistoryRow): string[] =>
    c.moves.map((x) => {
      const it = m.item(x.item);
      const title = it?.title ?? '';
      return `${x.item}${title ? ` ${title.length > 56 ? `${title.slice(0, 55)}…` : title}` : ''}: ${x.fromRelease ?? 'no release'} → ${x.toRelease ?? 'no release'}${x.toInitiative !== x.fromInitiative ? ` (${x.fromInitiative ?? 'no initiative'} → ${x.toInitiative ?? 'no initiative'})` : ''}`;
    });
  const action = (c: HistoryRow) => {
    if (c.undone || c.isUndo || ro) return null;
    if (c.canUndo)
      return (
        <button type="button" className="btn small" disabled={busy > 0 || undoing != null} onClick={() => void undo(c.ownerN!)}>
          {undoing === c.ownerN ? 'Undoing…' : 'Undo'}
          <span className="sr"> {c.summary.replace(/^owner /, 'You ')}</span>
        </button>
      );
    if (c.action === 'comment') return <span className="muted nundo">{whyNotUndo({ action: 'comment' } as Change)}</span>;
    if (!c.acknowledged)
      return <span className="muted nundo">{c.isMove || c.action.startsWith('release') || c.action.startsWith('initiative') || c.action.startsWith('comment.also') ? 'A newer change the agent has not read touches the same things: undo that one first.' : whyNotUndo({ action: c.action } as Change)}</span>;
    if (c.action === 'release.close') {
      const rid = c.targets.find((t) => t.kind === 'release' && m.released.some((r) => r.id === t.id))?.id;
      return rid ? (
        <button type="button" className="btn small" onClick={() => open({ type: 'reopen', rid, at: `${dayWord(c.at)} at ${hhmm(c.at)}` })}>
          Reopen…<span className="sr"> {rid}</span>
        </button>
      ) : null;
    }
    if (c.moves.some((x) => m.item(x.item)?.release === x.toRelease)) {
      return (
        <button type="button" className="btn small" onClick={() => open({ type: 'move', back: c })}>
          Move back…<span className="sr"> {c.summary.replace(/^owner /, 'You ')}</span>
        </button>
      );
    }
    const bug = c.targets.find((t) => t.kind === 'bug')?.id;
    if (bug)
      return (
        <a className="btn small quiet" href={`#/bug/${encodeURIComponent(bug)}`}>
          Open the bug
        </a>
      );
    const dec = c.targets.find((t) => t.kind === 'decision')?.id;
    if (dec)
      return (
        <a className="btn small quiet" href={`#/decision/${encodeURIComponent(dec)}`}>
          Open Decisions
        </a>
      );
    return null;
  };
  let day = '';
  const undoable = history.filter((c) => c.canUndo && c.ownerN != null);
  const byDevice = new Map<string, number>();
  for (const c of undoable) if (c.device) byDevice.set(c.device, (byDevice.get(c.device) ?? 0) + 1);
  const question = `Undo ${plural(undoable.length, 'change')}${byDevice.size ? `, ${[...byDevice].map(([d, n]) => `${n} made on ${d}`).join(', ')}` : ''}?`;
  return (
    <div className="r3">
      {ask && (
        <Dlg
          title={question}
          onClose={() => setAsk(false)}
          footer={
            <>
              <button type="button" className="btn quiet" onClick={() => setAsk(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={all}
                onClick={() => {
                  setAll(true);
                  void undoAll().finally(() => {
                    setAll(false);
                    setAsk(false);
                  });
                }}
              >
                {all ? 'Undoing…' : `Undo ${plural(undoable.length, 'change')}`}
              </button>
            </>
          }
        >
          <p className="sub">The agent has not read these yet. Each undo is listed as a change of its own.</p>
          <ul>
            {undoable.map((c) => (
              <li key={c.id}>
                {c.summary.replace(/^owner /, 'You ')}
                {c.device ? ` (made on ${c.device})` : ''}
              </li>
            ))}
          </ul>
        </Dlg>
      )}
      <div className="page">
        <div className="x-ph">
          <h1 className="vh1">History</h1>
          <span className="x-grow" />
          {nUndo > 1 && !ro && (
            <button type="button" className="btn small" disabled={busy > 0} onClick={() => setAsk(true)}>
              Undo all {nUndo}
            </button>
          )}
          <p className="lead">
            Every change you made, newest first. The agent reads your changes with dragsilk feed; until it has, you can undo them here, whichever device made them. After that, &quot;Move back…&quot; or &quot;Reopen…&quot; makes a new change that the agent sees. An undo is listed as a change of its own, and the change it reverses stays here, marked undone. Every comment, newest first, is on the <a href="#/comments">Comments</a> page.
          </p>
        </div>
        {history.length ? (
          <>
            <div className="x-ph" style={{ alignItems: 'center' }}>
              <span className="seg" role="group" aria-label="Which changes">
                {([['moves', 'Moves and releases'], ['all', 'Every change']] as const).map(([k, l]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={(k === 'moves') === moves}
                    onClick={() => {
                      location.hash = k === 'moves' ? '#/history/moves' : '#/history';
                    }}
                  >
                    {l}
                  </button>
                ))}
              </span>
              <p className="sub">
                {moves ? `Moves, release changes and initiative changes: ${list.length} of ${plural(history.length, 'change')}. Every change also lists severity, queue and decision answers.` : plural(history.length, 'change')}
                {unread ? ` · ${unread} not read by the agent yet` : ''}
                {nUndo ? `, ${nUndo} of them can still be undone` : ''}.
              </p>
            </div>
            {list.length ? (
              <ul className="x-box hlist" aria-label="History, newest first">
                {list.map((c) => {
                  const d = dayWord(c.at);
                  const head = d !== day ? <li className="hday"><h2>{d}</h2></li> : null;
                  day = d;
                  const ms = movesText(c);
                  return (
                    <Fragment key={`h${c.id}`}>
                      {head}
                      <li className={`hrow${c.undone ? ' undone' : ''}${c.isUndo ? ' isundo' : ''}${c.acknowledged ? ' read' : ''}`} data-change={c.id}>
                        <span className="when">{hhmm(c.at)}</span>
                        <span className="x-who">
                          {c.by === 'owner' ? 'You' : c.by}
                          {c.device ? <span className="x-dev">(made on {c.device})</span> : null}
                        </span>
                        <div className="x-what">
                          <span className="wt">{c.summary.replace(/^owner /, 'You ')}</span>
                          {c.undone ? <span className="ust"> undone{undoneAt(c) ? ` at ${undoneAt(c)}` : ''}</span> : null}
                          {ms.length > 0 && (
                            <ul>
                              {ms.map((l) => (
                                <li key={l}>{l}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                        {c.acknowledged ? (
                          <span className="unread isread">Read by the agent{c.acknowledgedAt ? ` at ${hhmm(c.acknowledgedAt)}` : ''}</span>
                        ) : (
                          <span className="unread">
                            <i className="g g-mine" aria-hidden="true" />
                            Not read by the agent yet
                          </span>
                        )}
                        <span className="hact">{action(c)}</span>
                      </li>
                    </Fragment>
                  );
                })}
              </ul>
            ) : (
              <div className="x-box" style={{ padding: 16 }}>
                <p className="x-empty empty" style={{ padding: 0 }}>
                  No moves or release changes yet. &quot;Every change&quot; lists the rest.
                </p>
              </div>
            )}
          </>
        ) : (
          <div className="x-box" style={{ padding: 16 }}>
            <p className="x-empty empty" style={{ padding: 0 }}>
              No changes yet. Every change you make is listed here with its time, and stays listed after an undo.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
