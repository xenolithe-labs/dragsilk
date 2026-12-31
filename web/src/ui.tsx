import { Fragment, useMemo, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Change, WorkRow } from '../../src/lib/types.ts';
import { STAGES } from '../../src/lib/types.ts';
import type { TurnRowOut } from '../../src/lib/turns.ts';
import { agentReplyWord, canUndo, SEV_WORD, stageNo, stageWord, turnChipOf } from './derive.ts';
import { linkFor } from './hash.ts';
import { useStore } from './store.tsx';
import { releaseName } from './relname.ts';
import { hostOf, safeHref } from './r4feat.ts';

export type GlyphKind =
  | 'pass'
  | 'fail'
  | 'not-run'
  | 'running'
  | 'waiting'
  | 'blocked'
  | 'paused'
  | 'queued'
  | 'done'
  | 'planned'
  | 'in-progress'
  | 'dropped'
  | 'mine'
  | 'clock';

const GLYPH: Record<GlyphKind, string> = {
  pass: 'g-pass',
  fail: 'g-fail',
  'not-run': 'g-notrun',
  running: 'g-run',
  waiting: 'g-wait',
  blocked: 'g-block',
  paused: 'g-pause',
  queued: 'g-queue',
  done: 'g-pass',
  planned: 'g-plan',
  'in-progress': 'g-run',
  dropped: 'g-plan',
  mine: 'g-mine',
  clock: 'g-clock',
};
export const Glyph = ({ k }: { k: GlyphKind }) => <i className={`g ${GLYPH[k]}`} aria-hidden="true" />;

const LABEL: Record<string, string> = {
  pass: 'Passed',
  fail: 'Failed',
  'not-run': 'Not run',
  running: 'Running',
  waiting: 'Waiting',
  blocked: 'Blocked',
  paused: 'Paused',
  queued: 'Queued, nobody assigned',
  done: 'Done',
  planned: 'Planned',
  'in-progress': 'In progress',
  dropped: 'Dropped',
};

/** Glyph shape plus a word: status is never colour alone. */
export const StatusChip = ({ k, label }: { k: GlyphKind; label?: string }) => (
  <span className={`st st-${k}`}>
    <Glyph k={k} />
    <span>{label ?? LABEL[k] ?? k}</span>
  </span>
);

/** The chip of an open decision or a work item that waits on the owner, from its derived turn: "Your turn" or "Agent's turn: replying to your comment 14:06". `fallback` is the old wording, for a server that sent no turn. */
export const TurnChip = ({ turn, fallback }: { turn: TurnRowOut | undefined; fallback?: string }) => {
  const c = turnChipOf(turn, fallback);
  return <StatusChip k={c.k} label={c.label} />;
};

/** `waiting_on_effective` is the typed `waiting_on` moved by the turn (see src/graph/turns.ts): an owner comment makes a work item that waits on you wait on an agent's reply. */
export function workStatus(w: Pick<WorkRow, 'state' | 'waiting_on'> & { waiting_on_effective?: string | undefined; turn?: { cause: string } | undefined }): { k: GlyphKind; label: string } {
  if (w.state === 'waiting') {
    if (agentReplyWord(w)) return { k: 'running', label: agentReplyWord(w)! };
    if (w.waiting_on === 'owner') return { k: 'waiting', label: 'Waiting on you' };
    if (w.waiting_on === 'machine') return { k: 'waiting', label: 'Waiting for a quiet machine' };
    if (w.waiting_on === 'agent') return { k: 'waiting', label: 'Waiting on an agent' };
    return { k: 'waiting', label: 'Waiting' };
  }
  return { k: w.state, label: LABEL[w.state] ?? w.state };
}

export const SevChip = ({ sev }: { sev: string }) => (
  <span className={`sev sev-${sev}`}>
    <i className={`sg sg-${sev}`} aria-hidden="true" />
    <span>{SEV_WORD[sev] ?? sev}</span>
  </span>
);

export const ReleaseChip = ({ release }: { release: string }) => <span className="chip rel">{release ? releaseName(release) : 'no release'}</span>;

/** Short chip for rows. */
export const PendingChip = ({ text = 'not picked up' }: { text?: string }) => (
  <span className="mine mine-s" title="You changed this. Your lead agent has not picked it up yet.">
    <Glyph k="clock" />
    <span>{text}</span>
  </span>
);

/** Full sentence for reading panes. */
export function PendingNote({ changes, text = 'changed by you, not yet picked up', extra, onUndo }: { changes: Change[]; text?: string; extra?: ReactNode; onUndo?: () => void }) {
  const { ro } = useStore();
  if (!changes.length) return null;
  const last = changes[changes.length - 1]!;
  return (
    <span className="mine">
      <Glyph k="clock" />
      <span>{text}</span>
      {extra}
      {!ro && onUndo && canUndo(last) && (
        <button className="lnk" type="button" onClick={onUndo}>
          Undo
        </button>
      )}
    </span>
  );
}

export const Kbd = ({ k }: { k: string }) => <kbd>{k}</kbd>;

export function Track({ stage, state, compact }: { stage: string; state: string; compact?: boolean }) {
  const at = stageNo(stage) - 1;
  const text = `stage ${at + 1} of ${STAGES.length}: ${stageWord(stage)}`;
  return (
    <span className={`track${compact ? ' track-c' : ''}`} role="img" aria-label={text} title={text}>
      {STAGES.map((s, i) => (
        <i key={s} className={i < at ? 'tdone' : i === at ? `tnow t-${state}` : 'tnext'} title={stageWord(s)} />
      ))}
    </span>
  );
}

export function CheckSummary({ w }: { w: Pick<WorkRow, 'checks' | 'stage'> }) {
  const c = { pass: 0, fail: 0, nr: 0 };
  for (const k of w.checks) {
    if (k.result === 'pass') c.pass++;
    else if (k.result === 'fail') c.fail++;
    else c.nr++;
  }
  if (!w.checks.length) {
    // "no checks recorded" only from the build stage on: before it, no checks are expected.
    return stageNo(w.stage) >= 4 ? <span className="muted">no checks recorded</span> : null;
  }
  return (
    <>
      {c.nr > 0 && (
        <span className="cs cs-notrun">
          <Glyph k="not-run" />
          <b>{c.nr}</b> not run
        </span>
      )}
      {c.fail > 0 && (
        <span className="cs cs-fail">
          <Glyph k="fail" />
          <b>{c.fail}</b> failed
        </span>
      )}
      {c.pass > 0 && (
        <span className="cs cs-pass">
          <Glyph k="pass" />
          <b>{c.pass}</b> passed
        </span>
      )}
    </>
  );
}

const ID_RE = /\b(W\d+|BUG-[A-Za-z0-9()-]+|I-\d{3,}|E-\d{4,}|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/g;

/** Ids in text (W140, BUG-..., I-012, E-0001, work slugs) become links to the record. */
export function Linkify({ text }: { text: string }) {
  const { state } = useStore();
  const work = useMemo(() => new Set(state?.work.map((w) => w.id) ?? []), [state?.work]);
  const parts = useMemo(() => {
    const out: ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(ID_RE)) {
      const id = m[0];
      const href = linkFor(id, work);
      if (!href) continue;
      const at = m.index ?? 0;
      if (at > last) out.push(text.slice(last, at));
      out.push(
        <a key={at} href={href}>
          {id}
        </a>,
      );
      last = at + id.length;
    }
    out.push(text.slice(last));
    return out;
  }, [text, work]);
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>{p}</Fragment>
      ))}
    </>
  );
}

function linkChildren(children: ReactNode): ReactNode {
  if (typeof children === 'string') return <Linkify text={children} />;
  if (Array.isArray(children)) return children.map((c, i) => <Fragment key={i}>{linkChildren(c as ReactNode)}</Fragment>);
  return children;
}

/** An in-page anchor or a path of this page's own server (`/files/E-0001.png`): no host to show. `//host` is another site. */
const isOwnLink = (u: string): boolean => u.startsWith('#') || (u.startsWith('/') && !u.startsWith('//') && !u.startsWith('/\\'));

/**
 * Markdown with no raw HTML: `skipHtml` drops it, urls go through react-markdown's own filter, pictures are never loaded.
 * `doc` is for a whole Markdown file (an attached plan, brief or report): GitHub tables (remark-gfm, scrolling inside their own box)
 * and every heading level kept below the page's own headings (h1 and h2 as h3, the rest as h4).
 */
export function Md({ text, flat, doc }: { text: string; flat?: boolean; doc?: boolean }) {
  return (
    <div className="md">
      <Markdown
        skipHtml
        remarkPlugins={doc ? [remarkGfm] : undefined}
        urlTransform={(u) => (isOwnLink(u) ? u : (safeHref(u) ?? ''))}
        components={{
          p: ({ node: _n, children }) => <p>{linkChildren(children)}</p>,
          li: ({ node: _n, children }) => <li>{linkChildren(children)}</li>,
          // the host stands beside the link text, so a text that reads like one address cannot lead to another (S5)
          a: ({ node: _n, href, children }) => {
            if (href && isOwnLink(href)) return <a href={href} target={href.startsWith('#') ? undefined : '_blank'} rel="noreferrer noopener">{children}</a>;
            const ok = safeHref(href);
            return ok ? (
              <>
                <a href={ok} target="_blank" rel="noreferrer noopener">
                  {children}
                </a>
                <span className="muted"> ({hostOf(ok)})</span>
              </>
            ) : (
              <span>{children}</span>
            );
          },
          h1: ({ node: _n, children }) => <h3 className="md-h">{children}</h3>,
          h2: ({ node: _n, children }) => (flat && !doc ? <h4 className="md-h">{children}</h4> : <h3 className="md-h">{children}</h3>),
          ...(doc
            ? {
                h3: ({ node: _n, children }: { node?: unknown; children?: ReactNode }) => <h4 className="md-h">{children}</h4>,
                h4: ({ node: _n, children }: { node?: unknown; children?: ReactNode }) => <h4 className="md-h">{children}</h4>,
                h5: ({ node: _n, children }: { node?: unknown; children?: ReactNode }) => <h4 className="md-h">{children}</h4>,
                h6: ({ node: _n, children }: { node?: unknown; children?: ReactNode }) => <h4 className="md-h">{children}</h4>,
                table: ({ node: _n, children }: { node?: unknown; children?: ReactNode }) => (
                  <div className="md-tbl" role="region" aria-label="Table" tabIndex={0}>
                    <table>{children}</table>
                  </div>
                ),
              }
            : {}),
          img: ({ node: _n, alt }) => <span className="muted">[picture: {alt}]</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

/** Where a snapshot page has no editing controls. */
export const AskLine = ({ id }: { id: string }) => (
  <p className="muted ask-line">
    To change this, comment with: <span className="mono">{id}</span>
  </p>
);

export const TW = () => <i className="tw" aria-hidden="true" />;

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Notice({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="notice" role="status">
      <h2 className="h2">{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
