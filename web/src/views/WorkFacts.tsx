// Work state from facts (item I-087): what git and the tracker's own log prove about a work item, next to the stage somebody typed.
// The marks reuse the look the list already has (`stale-w`, `chip`, `meta`, `waitline`): nothing here is a new kind of card.
import { useState } from 'react';
import { gql } from '../graph.ts';
import { useStore } from '../store.tsx';
import type { StateResponse, WorkRow } from '../../../src/lib/types.ts';
import { activityWords, dayWords, idleWords, mergedWords, type ReleaseTagFact } from '../../../src/lib/work-facts.ts';
import { Glyph } from '../ui.tsx';

/** The facts of a row in the list: one line of words, and the marks that ask for a look. Nothing when the server sent no facts. */
export function FactsLine({ w, s }: { w: WorkRow; s: StateResponse }) {
  const f = w.facts;
  if (!f) return null;
  const merged = f.commits > 0 ? mergedWords(f) : null;
  const done = w.state === 'done' || w.state === 'dropped';
  const open = !done;
  if (!merged && !f.idle && f.stale.length === 0 && !f.owed && !open) return null;
  return (
    <span className="s s-facts">
      {merged && <span data-testid="facts-merged">{merged}</span>}
      {open && <span data-testid="facts-activity">{activityWords(s.now, f)}</span>}
      {f.idle && (
        <b className="stale-w" data-testid="facts-idle">
          <Glyph k="not-run" />
          {idleWords(f.idle)}
        </b>
      )}
      {f.stale.map((x) => (
        <b className="stale-w" key={x.kind} data-testid="facts-stale">
          <Glyph k="not-run" />
          {x.kind === 'next' ? 'next step' : 'waiting note'} {x.text}
        </b>
      ))}
      {f.owed && (
        <span className="chip wraps" title={`${f.owed.by}: ${f.owed.reason}`} data-testid="facts-owed">
          more is owed: {f.owed.reason.length > 60 ? `${f.owed.reason.slice(0, 58)}…` : f.owed.reason}
        </span>
      )}
    </span>
  );
}

function UndoRelease({ n }: { n: number }) {
  const { ro, refresh } = useStore();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (ro) return null;
  return (
    <>
      <button
        type="button"
        className="btn small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          gql(`mutation { undoAgentChange(n: ${Math.trunc(n)}, caller: {by: "owner"}) { ok } }`)
            .then(() => refresh())
            .catch((e: unknown) => setErr(e instanceof Error ? e.message : 'Could not undo.'))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? 'Undoing…' : 'Undo'}
      </button>
      {err && <span className="muted"> {err}</span>}
    </>
  );
}

/** The same facts on the work item's own page, under its stage. */
export function FactsBlock({ w, s }: { w: WorkRow; s: StateResponse }) {
  const f = w.facts;
  if (!f) return null;
  return (
    <>
      <p className="meta" aria-label="Facts from git and the tracker's log">
        <span>
          Merged <b>{f.mergedInto.length === 0 ? 'into no release or integration branch' : f.mergedInto.map((m) => `${m.branch} (${dayWords(m.at)})`).join(', ')}</b>
        </span>
        <span>
          Commits <b>{f.commits}</b>, not merged <b>{f.unmerged}</b>
        </span>
        {f.broughtIn > 0 && (
          <span data-testid="facts-brought-in">
            <b>{f.broughtIn}</b> not in any release branch, older than the merge
          </span>
        )}
        <span>
          Activity <b>{activityWords(s.now, f)}</b>
        </span>
        {f.tags.length > 0 && (
          <span>
            In tag <b className="mono">{f.tags.map((t) => t.slice(t.indexOf(':') + 1)).join(', ')}</b>
          </span>
        )}
      </p>
      {f.idle && (
        <p className="waitline stale-w" data-testid="facts-idle">
          <Glyph k="not-run" /> {idleWords(f.idle)}
        </p>
      )}
      {f.stale.map((x) => (
        <p className="waitline stale-w" key={x.kind} data-testid="facts-stale">
          <Glyph k="not-run" /> The {x.kind === 'next' ? 'next step' : 'waiting note'} {x.text}. A new note clears this.
        </p>
      ))}
      {f.autoReleased && (
        <p className="waitline" data-testid="facts-auto">
          Set to released and done by the sync, from tag <span className="mono">{f.autoReleased.tag}</span>, on {dayWords(f.autoReleased.at)}. <UndoRelease n={f.autoReleased.n} />
        </p>
      )}
      {f.owed && (
        <p className="waitline">
          <b>More is owed on this work:</b> {f.owed.reason} ({f.owed.by})
        </p>
      )}
    </>
  );
}

/** Tags that exist while their release is not closed: the owner closes the release; an agent has no command for it. */
export function TagNotices({ tags }: { tags: ReleaseTagFact[] }) {
  if (tags.length === 0) return null;
  return (
    <div className="notice" role="status" data-testid="release-tags">
      {tags.map((t) => (
        <p key={`${t.repo}:${t.tag}`}>
          <Glyph k="not-run" /> Tag <span className="mono">{t.tag}</span> exists since {dayWords(t.since)}; the release <span className="mono">{t.release}</span> is not closed
          {t.openWork > 0 ? ` (${t.openWork} of its work items are not at released)` : ''}.
        </p>
      ))}
    </div>
  );
}
