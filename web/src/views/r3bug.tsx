// The bug page's "Who will deal with it" (the item that covers the bug, its initiative and release, or "nobody has planned it"
// with "Attach to an item…"), the line a bug row carries in the list, and the release a bug holds, in plain words.
import { useRel } from '../relname.ts';
import { useMemo } from 'react';
import { useModel, useR3 } from '../r3ctx.tsx';
import { St } from '../r3ui.tsx';
import { STATUS_WORD } from '../r3.ts';
import { useStore } from '../store.tsx';

/** The items that COVER a bug (the page reads the item's own list of bugs). */
export function useCovering(bugId: string) {
  const { state } = useStore();
  return useMemo(() => (state?.items ?? []).filter((i) => i.bugs.includes(bugId)), [state, bugId]);
}

export function CoverLine({ bugId }: { bugId: string }) {
  const m = useModel();
  const cov = useCovering(bugId)[0];
  if (!cov) return <span className="muted">no item covers it</span>;
  const it = m.item(cov.id);
  const rel = m.rel(it?.release ?? cov.release);
  const ini = m.ini(it?.initiative);
  return (
    <span>
      Covered by {cov.id} · {rel?.kind === 'shelf' ? `Shelf: ${rel.id}` : (rel?.id ?? cov.release)}
      {ini ? ` · ${ini.title}` : ''}
    </span>
  );
}

export function WhoDeals({ bugId }: { bugId: string }) {
  const m = useModel();
  const { ro } = useStore();
  const { open } = useR3();
  const cov = useCovering(bugId);
  const first = cov[0];
  const it = first ? m.item(first.id) : undefined;
  const rel = m.rel(it?.release ?? first?.release ?? '');
  const ini = m.ini(it?.initiative);
  return (
    <section className="r3" aria-labelledby="who-h">
      <h2 className="ph mb" id="who-h">
        Who will deal with it
      </h2>
      {first ? (
        <div className="callout x-ok">
          <p>
            <b>
              Covered by <a href={`#/item/${first.id}`}>{first.id} {first.title}</a>
            </b>
          </p>
          <dl className="kv x-kv" style={{ marginTop: 6 }}>
            <dt>Initiative</dt>
            <dd>{ini ? <a href={`#/initiative/${ini.id}`}>{ini.title}</a> : 'In no initiative'}</dd>
            <dt>{rel?.kind === 'shelf' ? 'Shelf' : 'Release'}</dt>
            <dd className="mono">{rel?.id ?? first.release}</dd>
            <dt>Item status</dt>
            <dd>
              <St k={first.status} label={STATUS_WORD[first.status] ?? first.status} />
            </dd>
          </dl>
          {!ro && (
            <p style={{ marginTop: 8 }}>
              <button type="button" className="btn small" onClick={() => open({ type: 'attach', bid: bugId })}>
                Change the item…
              </button>
            </p>
          )}
        </div>
      ) : (
        <div className="callout x-warn">
          <p>
            <b>No item covers this bug, so nobody has planned it.</b> Attach it to an item and it follows that item&apos;s initiative and release.
          </p>
          {!ro && (
            <p style={{ marginTop: 8 }}>
              <button type="button" className="btn primary" onClick={() => open({ type: 'attach', bid: bugId })}>
                Attach to an item…
              </button>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** "the 0.8.0 release (it must be fixed: 0.8.0 cannot ship before it is)", or "no release back"; a released release is not named. */
export function HoldsWords({ releases, severity }: { releases: string[]; severity: string }) {
  const m = useModel();
  const rel = useRel();
  const live = releases.filter((r) => m.rel(r)?.status !== 'released');
  if (!live.length) return <>Holds no release back</>;
  const names = live.map(rel).join(' and ');
  return (
    <>
      Holds the {names} {live.length === 1 ? 'release' : 'releases'} ({severity === 'blocker' ? 'a blocker bug' : 'it must be fixed'}: {names} cannot ship before it is)
    </>
  );
}
