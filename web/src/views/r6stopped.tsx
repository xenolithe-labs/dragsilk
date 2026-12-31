// I-118: the links of a record that stopped being true (docs/protocol.md). The other lists of the page
// show live links only; this one, under "Related", shows each stopped link as stopped: the link, the day it stopped, who
// stopped it and why. The reason is text another person or agent wrote: shown as plain text, never as markup.
import { useEffect, useState } from 'react';
import { gql } from '../graph.ts';
import { stableHash } from '../hash.ts';
import { readOnly } from '../api.ts';
import { useStore } from '../store.tsx';

interface Stopped {
  type: string;
  from: string;
  to: string;
  state: string;
  stoppedAt: string | null;
  stoppedBy: string | null;
  reason: string | null;
}

const Q = `query($of: ID) { validLinks(of: $of, stopped: true) { links { type from to state stoppedAt stoppedBy reason } } }`;

/** The words of a link type, read from its start: "builds", "covers", "is about". */
const VERB: Record<string, string> = { BUILDS: 'builds', COVERS: 'covers', ABOUT: 'is about' };

export function StoppedLinks({ id }: { id: string }) {
  const [list, setList] = useState<Stopped[]>([]);
  const { version } = useStore();
  useEffect(() => {
    let live = true;
    if (readOnly) return;
    gql<{ validLinks: { links: Stopped[] } }>(Q, { of: id })
      .then((d) => live && setList(d.validLinks.links.filter((l) => l.state === 'stopped')))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [id, version]);
  if (readOnly || list.length === 0) return null;
  return (
    <details className="cx-rel cx-stopped">
      <summary>
        {list.length} stopped {list.length === 1 ? 'link' : 'links'}
      </summary>
      <ul className="cx-list">
        {list.map((l) => (
          <li key={`${l.type}|${l.from}|${l.to}|${l.stoppedAt ?? ''}`} className="cx-line">
            <span className="cx-ki">
              <a href={stableHash(l.from)}>{l.from}</a> <s>{VERB[l.type] ?? l.type}</s> <a href={stableHash(l.to)}>{l.to}</a>
            </span>{' '}
            <span className="cx-text">
              <b>stopped</b> {l.stoppedAt ? new Date(l.stoppedAt).toLocaleDateString() : ''}
              {l.stoppedBy ? ` by ${l.stoppedBy}` : ''}
              {l.reason ? `: ${l.reason}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
