// Extracted facts (I-133, D723): the section "Extracted (not typed)" of a record's page, collapsed by default. What an agent's model
// wrote from text about this record, each row labelled "extracted", with the source it was read from, the quote or the lines, who
// wrote it and with which model. The owner confirms (the fact is `confirmed`, nothing more) or dismisses. Nothing here is counted
// anywhere else on the page. Text is plain text through `cleanText` (the server's secret net has already judged it).
import { useEffect, useState } from 'react';
import { ApiError, gql, newKey } from '../graph.ts';
import { readOnly } from '../api.ts';
import { cleanText } from '../plain.ts';
import { stableHash } from '../hash.ts';
import { useStore } from '../store.tsx';

export interface ExtractedRef {
  id: string;
  kind: string;
}
export interface ExtractedFactRow {
  id: string;
  label: string;
  statement: string;
  subject: ExtractedRef;
  object: ExtractedRef | null;
  source: ExtractedRef;
  quote: string | null;
  lines: string | null;
  quoteSeen: boolean | null;
  by: string;
  model: string;
  at: string;
  state: string;
  stateBy: string | null;
  stateAt: string | null;
  withheld: string | null;
}

const FACTS_Q = `query ExtractedFacts($about: ID) { extractedFacts(about: $about, state: "all") { id label statement subject { id kind } object { id kind } source { id kind } quote lines quoteSeen by model at state stateBy stateAt withheld } }`;

export async function loadExtracted(about: string): Promise<ExtractedFactRow[]> {
  if (readOnly) throw new ApiError('This page is a read-only snapshot.', 0);
  return (await gql<{ extractedFacts: ExtractedFactRow[] }>(FACTS_Q, { about })).extractedFacts;
}

async function judge(id: string, to: 'confirm' | 'dismiss'): Promise<void> {
  const name = to === 'confirm' ? 'confirmExtractedFact' : 'dismissExtractedFact';
  await gql(`mutation($id: ID!, $ck: String!) { m: ${name}(id: $id, caller: {by: "owner", clientKey: $ck}) { ok } }`, { id, ck: newKey() });
}

const STATE_WORD: Record<string, string> = { extracted: 'not judged', confirmed: 'confirmed by the owner', dismissed: 'dismissed' };

export function ExtractedSection({ id }: { id: string }) {
  const { version, ro } = useStore();
  const [rows, setRows] = useState<ExtractedFactRow[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (readOnly) return;
    let dead = false;
    loadExtracted(id).then(
      (r) => !dead && (setRows(r), setErr('')),
      (e: unknown) => !dead && setErr(e instanceof Error ? e.message : 'The extracted facts could not be read.'),
    );
    return () => {
      dead = true;
    };
  }, [id, version, tick]);
  if (readOnly) return null;
  const act = async (x: ExtractedFactRow, to: 'confirm' | 'dismiss') => {
    setBusy(true);
    try {
      await judge(x.id, to);
      setTick((t) => t + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };
  const open = (rows ?? []).filter((r) => r.state !== 'dismissed');
  const hid = `xf-h-${id}`;
  return (
    <details className="sec xf" id={`extracted-${id}`} data-testid="extracted-section">
      <summary style={{ display: 'flex', alignItems: 'baseline', gap: 8, cursor: 'pointer' }}>
        <h2 className="ph" id={hid} style={{ display: 'inline' }}>
          Extracted (not typed)
        </h2>
        {rows && <span className="n">{open.length}</span>}
      </summary>
      <p className="hint">Facts an agent's language model wrote from text. They are guesses with a source: they count in no list, check, roadmap or release. Confirming one marks it confirmed and nothing more.</p>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      {rows === null && !err && <p className="muted" role="status">Reading the extracted facts…</p>}
      {rows && rows.length === 0 && <p className="empty">No extracted facts about this record.</p>}
      {rows && rows.length > 0 && (
        <ul className="rlist xf-list">
          {rows.map((x) => (
            <li key={x.id} className={`xf-row xf-${x.state}`}>
              <p>
                <span className="chip">extracted</span> <span className="mono">{x.id}</span> {cleanText(x.statement)}
                {x.object && (
                  <>
                    {' '}
                    (<a href={stableHash(x.object.id)}>{x.object.id}</a>)
                  </>
                )}
              </p>
              <p className="muted">
                From <a href={stableHash(x.source.id)}>{x.source.id}</a>
                {x.lines ? `, lines ${x.lines}` : ''}
                {x.quote ? <>: <q>{cleanText(x.quote)}</q></> : null}
                {x.quoteSeen === false ? ' (the quote is not in the text the tracker holds for the source)' : ''}
              </p>
              <p className="muted">
                Written by {cleanText(x.by)} with {cleanText(x.model)}, {x.at.slice(0, 10)}. {STATE_WORD[x.state] ?? x.state}.
              </p>
              {!ro && x.state !== 'confirmed' && (
                <button type="button" className="btn small" disabled={busy} onClick={() => void act(x, 'confirm')}>
                  Confirm<span className="sr"> {x.id}</span>
                </button>
              )}
              {!ro && x.state !== 'dismissed' && (
                <button type="button" className="btn small" disabled={busy} onClick={() => void act(x, 'dismiss')}>
                  Dismiss<span className="sr"> {x.id}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
