// Round 4 B7: the "Code links" lists of `dragsilk doctor`, shown inside the Health panel. Read when the panel opens (the doctor reads git
// caches in the graph; nothing here writes). Wording follows the design prototype.
import { useEffect, useState } from 'react';
import { useStore } from '../store.tsx';
import { loadDoctor, type Doctor, type DoctorLine, type DoctorList } from '../r4.ts';
import { hashOf, stableHash } from '../hash.ts';
import { plural } from '../ui.tsx';

/** The one command that clears a list. The API gives a command per line; the list shows the first one with the line's own id made generic. */
const clearsWith = (l: DoctorList): string | null => {
  const first = l.lines.find((x) => x.command);
  if (!first?.command) return null;
  let c = first.command;
  if (first.id) c = c.split(first.id).join(/^BUG-/.test(first.id) ? 'BUG-…' : '<id>');
  return c;
};

const idLink = (id: string | null) => {
  if (!id) return null;
  if (/^BUG-/.test(id)) return <a href={hashOf('bugs', id)}>{id}</a>;
  if (/^(I|P)-\d/.test(id)) return <a href={stableHash(id)}>{id}</a>;
  return <span className="mono">{id}</span>;
};

/** B2: a line of "commits that name work the tracker does not know" shows the exact command and one button that runs it. No record is made from commit text: the person presses it. */
function Create({ x, onDone }: { x: DoctorLine; onDone: () => void }) {
  const { write, ro } = useStore();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const w = x.createWork;
  if (!w) return null;
  return (
    <span className="dcreate">
      <code className="dcmd1">{x.command}</code>
      {!ro && (
        <>
          {' '}
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setErr('');
              const r = await write('newWork', { id: w.id, title: w.title, release: w.release, summary: w.summary }, () => ({ lead: 'Work item created.', text: ` ${w.id} now exists in ${w.release}. Nothing else was made from the commit text.`, hist: true }));
              setBusy(false);
              if (r.ok) onDone();
              else setErr(r.message);
            }}
          >
            Create work item {w.id}
          </button>
        </>
      )}
      {err && (
        <span className="bad-t" role="alert">
          {' '}
          {err}
        </span>
      )}
    </span>
  );
}

function Lines({ l, onDone }: { l: DoctorList; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="dt">
      <button type="button" className="dlink" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-keep>
        Examples and why<span className="sr"> for {l.title}</span>
      </button>
      {open && (
        <ul className="dex">
          {l.lines.slice(0, 5).map((x, i) => (
            <li key={`${x.id ?? ''}${i}`}>
              {idLink(x.id)} {x.id && x.text.startsWith(x.id) ? x.text.slice(x.id.length).replace(/^[\s:]+/, '') : x.text}
              {x.createWork && (
                <>
                  <br />
                  <Create x={x} onDone={onDone} />
                </>
              )}
            </li>
          ))}
          {l.count > 5 && <li className="muted">and {l.count - 5} more (dragsilk doctor lists them)</li>}
        </ul>
      )}
      {open && l.why && <p className="muted dwhy">{l.why}</p>}
    </div>
  );
}

function Row({ l, ruleStart, onDone }: { l: DoctorList; ruleStart: string | null; onDone: () => void }) {
  const cmd = clearsWith(l);
  if (l.count > 0)
    return (
      <li className={`dl has${l.information ? ' info' : ''}`}>
        <div className="dtop">
          <b className="dn">{l.count}</b>
          <span className="dtitle">
            {l.title}
            {l.information && <span className="chip dinfo">for information</span>}
          </span>
        </div>
        {cmd && (
          <p className="dcmd">
            <span className="muted">Clears with</span> <code>{cmd}</code>
          </p>
        )}
        {(l.lines.length > 0 || l.why) && <Lines l={l} onDone={onDone} />}
      </li>
    );
  if (l.beforeRule)
    return (
      <li className="dl wait">
        <span className="wt2">
          <i className="g g-info" aria-hidden="true" />
          <span>
            {l.title}: <b>not yet</b>. <span className="muted">Starts with {ruleStart ? `the commit rule (${ruleStart})` : 'the commit rule'}: no commit carries Work: or Bug: before it.</span>
          </span>
        </span>
      </li>
    );
  return (
    <li className="dl none">
      <span className="ok-t">
        <i className="g g-done" aria-hidden="true" />
        <span>
          {l.title}: <b>none</b>. <span className="muted">{l.why || 'None found.'}</span>
        </span>
      </span>
    </li>
  );
}

export function CodeLinks() {
  const [d, setD] = useState<Doctor | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    loadDoctor().then(
      (x) => live && setD(x),
      (e: unknown) => live && setErr(e instanceof Error ? e.message : 'The Code links could not be read.'),
    );
    return () => {
      live = false;
    };
  }, [tick]);
  return (
    <section aria-labelledby="codelinks-h" className="codelinks">
      <h3 id="codelinks-h" className="dh">
        Code links
      </h3>
      {err ? (
        <p className="bad-t" role="alert">
          {err}
        </p>
      ) : !d ? (
        <p className="muted" role="status">
          Reading the code links...
        </p>
      ) : (
        <Body d={d} onDone={() => setTick((t) => t + 1)} />
      )}
    </section>
  );
}

function Body({ d, onDone }: { d: Doctor; onDone: () => void }) {
  const gaps = d.lists.filter((l) => !l.information);
  const info = d.lists.filter((l) => l.information);
  const kinds = gaps.filter((l) => l.count > 0).length;
  return (
    <>
      <p className="muted">
        What the tracker found missing when it read git: {kinds ? `${plural(kinds, 'kind')} of gap to clear` : 'nothing to clear'}. Each line shows the command that clears it. <span className="mono">dragsilk doctor</span> prints the same.
      </p>
      <BeforeRule d={d} />
      <ul className="dlist">
        {gaps.map((l) => (
          <Row key={l.key} l={l} ruleStart={d.ruleStart} onDone={onDone} />
        ))}
      </ul>
      {info.length > 0 && (
        <>
          <h4 className="dh2">For information</h4>
          <ul className="dlist">
            {info.map((l) => (
              <Row key={l.key} l={l} ruleStart={d.ruleStart} onDone={onDone} />
            ))}
          </ul>
        </>
      )}
      <p className="muted dexit">
        <span className="mono">dragsilk doctor</span> exits with {d.exitCode}: {d.exitCode === 0 ? 'nothing to clear' : `${plural(kinds, 'kind')} to clear`}. Lists marked for information never change it.
      </p>
    </>
  );
}

/** B1: the same number `dragsilk doctor` prints on its "before the rule" line, expandable to the commits. */
function BeforeRule({ d }: { d: Doctor }) {
  const [open, setOpen] = useState(false);
  const n = d.beforeRuleCommits;
  return (
    <div className="dbefore">
      <p>
        <b>Before the rule: {plural(n, 'commit')}</b>
        <span className="muted"> {d.ruleStart ? `Merged in from branches that forked before the commit rule (${d.ruleStart}).` : 'The commit rule has not started in any repository.'} They are not violations and are not counted in the lists below.</span>
        {n > 0 && (
          <>
            {' '}
            <button type="button" className="dlink" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-keep>
              {open ? 'Hide them' : 'Show them'}
              <span className="sr"> the commits before the rule</span>
            </button>
          </>
        )}
      </p>
      {open && (
        <ul className="dex dbl">
          {d.beforeRuleSample.map((x, i) => (
            <li key={`${x.id ?? ''}${i}`}>
              <span className="mono">{x.id}</span> {x.id && x.text.startsWith(x.id) ? x.text.slice(x.id.length).replace(/^[\s:]+/, '') : x.text}
            </li>
          ))}
          {n > d.beforeRuleSample.length && <li className="muted">and {n - d.beforeRuleSample.length} more (dragsilk doctor lists them)</li>}
        </ul>
      )}
    </div>
  );
}
