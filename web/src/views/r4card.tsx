// Round 4: the two small things a bug card in the list shows: the first "before" picture (64x40) and the code marker.
import { useState } from 'react';
import { fileUrl } from '../api.ts';

export function CardThumb({ pic }: { pic: { file: string; title: string } | null }) {
  const [broken, setBroken] = useState(false);
  if (!pic || broken) return null;
  return <img className="r4th" src={fileUrl(pic.file)} alt="" loading="lazy" onError={() => setBroken(true)} />;
}

/** "Code changed" (these lines changed), "File changed elsewhere", or "Checking code…": never a status, never a severity. */
export function CardMarker({ marker }: { marker: string | null }) {
  if (marker === 'changed')
    return (
      <span className="r4 r4-card-mk">
        <span className="chip warnc">
          <i className="g g-recheck" aria-hidden="true" />
          Code changed
        </span>
      </span>
    );
  if (marker === 'elsewhere')
    return (
      <span className="r4 r4-card-mk">
        <span className="chip">
          <i className="g g-tilde" aria-hidden="true" />
          File changed elsewhere
        </span>
      </span>
    );
  if (marker === 'checking')
    return (
      <span className="r4 r4-card-mk">
        <span className="chip">Checking code…</span>
      </span>
    );
  return null;
}
