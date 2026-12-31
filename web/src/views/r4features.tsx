// Round 4, slice 2: the Features view (grouped by domain, folded, filters and search), one feature page, and the "Features" line
// on a bug, an item, a work item and an initiative. Boards: r4-7-features (a), r4-2 (the Features line: direct first, the owner
// package, then the shared ones folded). The registry is the only copy: nothing here edits it.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { hashOf, stableHash, useRoute } from '../hash.ts';
import { cleanText, DOC_KIND_WORD, loadFeature, loadFeatures, loadRecordFeatures, STATUS_WORD, type FeatureDomain, type FeaturePage, type FeatureRow, type FeaturesView, type RecordFeatures } from '../r4feat.ts';
import { flat } from './r4comments.tsx';
import { useTruncated } from './r4more.tsx';
import { ResearchSection } from './r4research.tsx';
import { useStore } from '../store.tsx';
import { plural } from '../ui.tsx';

const cut = (t: string, n: number): string => {
  if (t.length <= n) return t;
  const c = t.slice(0, n - 1);
  const at = c.lastIndexOf(' ');
  return `${(at > n * 0.5 ? c.slice(0, at) : c).trimEnd()}…`;
};

const StatusChip = ({ s }: { s: string }) => <span className={`fst2 fs-${s}`}>{STATUS_WORD[s] ?? s}</span>;
const EditionChip = ({ e }: { e: string }) => <span className="chip">{e}</span>;

/* ───────────────────────── the Features view ───────────────────────── */

interface Filters {
  q: string;
  domain: string;
  status: string;
  edition: string;
  bugs: boolean;
  work: boolean;
  noHelp: boolean;
}
const NONE: Filters = { q: '', domain: '', status: '', edition: '', bugs: false, work: false, noHelp: false };

const Row = memo(function Row({ f }: { f: FeatureRow }) {
  // D4: a description the row cuts with an ellipsis has a "more" control that shows the whole text
  const ref = useRef<HTMLSpanElement>(null);
  const [whole, setWhole] = useState(false);
  const cut = useTruncated(ref, whole, f.description);
  return (
    <li className="frow">
      <a className="fid mono" href={hashOf('features', f.id)}>
        {f.id}
      </a>
      <span className="fdw">
        <span className={`fdesc${whole ? ' whole' : ''}`} ref={ref} title={whole ? undefined : cleanText(f.description)}>
          {cleanText(f.description)}
        </span>
        {cut && (
          <button type="button" className="lnk more-t" aria-expanded={whole} onClick={() => setWhole((w) => !w)}>
            {whole ? 'less' : 'more'}
            <span className="sr"> of the description of {f.id}</span>
          </button>
        )}
      </span>
      <span className="fcol fc-st">
        <StatusChip s={f.status} />
      </span>
      <span className="fcol fc-ed">
        <EditionChip e={f.edition} />
      </span>
      <span className="fcol fn">
        <b>{f.openBugs}</b>
        <span className="pl"> open bugs</span>
      </span>
      <span className="fcol fn">
        <b>{f.work}</b>
        <span className="pl"> work</span>
      </span>
      <span className="fcol fn">
        <b>{f.documents}</b>
        <span className="pl"> documents</span>
      </span>
      <span className="fmk">
        {f.noHelpPage && (
          <span className="chip warnc" title="No help or architecture page. Documents of other kinds may still be linked.">
            no help page
          </span>
        )}
        {f.patternNoFiles && <span className="chip warnc">pattern matches no file</span>}
      </span>
    </li>
  );
});

function Group({ d, open, active, shown, onToggle }: { d: FeatureDomain; open: boolean; active: boolean; shown: FeatureRow[]; onToggle: () => void }) {
  const id = `fg-${d.name}`;
  return (
    <section className="fgrp">
      <h2 className="fgh">
        <button type="button" className="fgb" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <i className="chev" aria-hidden="true" />
          <span className="fdn">{d.name}</span>
          <span className="fgc muted">
            {plural(active ? shown.length : d.features, 'feature')}
            {active ? ` of ${d.features}` : ''} · {d.shipped} shipped · {d.inProgress} in progress · {d.planned} planned ·{' '}
            <span data-testid="domain-bugs" title="Each bug is counted once, even when it reaches several features of this domain, so this is not the sum of the rows below.">
              {plural(d.openBugs, 'open bug')} (distinct)
            </span>
          </span>
        </button>
      </h2>
      {open && (
        <ul className="flist" id={id}>
          {shown.map((f) => (
            <Row key={f.id} f={f} />
          ))}
        </ul>
      )}
    </section>
  );
}

function FeaturesList() {
  const { version } = useStore();
  const [v, setV] = useState<FeaturesView | null>(null);
  const [err, setErr] = useState('');
  const [f, setF] = useState<Filters>(NONE);
  const [openSet, setOpenSet] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let dead = false;
    loadFeatures().then(
      (x) => !dead && (setV(x), setErr('')),
      (e: unknown) => !dead && setErr(e instanceof Error ? e.message : 'The features could not be read.'),
    );
    return () => {
      dead = true;
    };
  }, [version]);
  const active = !!(f.q.trim() || f.domain || f.status || f.edition || f.bugs || f.work || f.noHelp);
  const searchable = useMemo(() => (v ? v.domains.flatMap((d) => d.rows).map((r) => [r, flat(`${r.id} ${r.description}`)] as const) : []), [v]);
  const matches = useMemo(() => {
    if (!v) return null;
    const exact = f.q.trim().toLowerCase();
    const words = f.q.toLowerCase().split(/\s+/).map(flat).filter(Boolean);
    const exactRow = exact ? searchable.find(([r]) => r.id === exact) : undefined;
    const ok = (r: FeatureRow, hay: string): boolean =>
      (!f.domain || r.domain === f.domain) &&
      (!f.status || r.status === f.status) &&
      (!f.edition || r.edition === f.edition) &&
      (!f.bugs || r.openBugs > 0) &&
      (!f.work || r.work > 0) &&
      (!f.noHelp || r.noHelpPage) &&
      (exactRow ? r.id === exactRow[0].id : words.every((w) => hay.includes(w)));
    const by = new Map<string, FeatureRow[]>();
    let n = 0;
    for (const [r, hay] of searchable) {
      if (!ok(r, hay)) continue;
      n++;
      const a = by.get(r.domain);
      if (a) a.push(r);
      else by.set(r.domain, [r]);
    }
    return { by, n };
  }, [v, searchable, f]);
  const set = <K extends keyof Filters>(k: K, val: Filters[K]) => setF((x) => ({ ...x, [k]: val }));
  const toggle = (name: string) =>
    setOpenSet((o) => {
      const n = new Set(o);
      if (!n.delete(name)) n.add(name);
      return n;
    });
  return (
    <div className="page c4page r4 r4f">
      <div className="x-ph">
        <h1 className="vh1">Features</h1>
        <p className="lead">
          Every feature in the registry, grouped by the registry&apos;s own domain names.{' '}
          {v ? `${v.total} features in ${v.domains.length} domains. ` : ''}The tracker keeps no copy to edit: change the registry, and the next sync shows it. <a href={hashOf('research')}>Research</a> saved about them is on its own page.
        </p>
      </div>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      {v && v.source === 'none' && <p className="callout warn">{v.note ?? 'The registry has not been read yet: the first sync reads it.'}</p>}
      <div className="c4find ffil">
        <label htmlFor="fq" className="sub">
          Find
        </label>
        <input id="fq" className="field" type="search" value={f.q} onChange={(e) => set('q', e.target.value)} placeholder="An id or words of the description" autoComplete="off" />
        <label className="sr" htmlFor="ff-domain">
          Domain
        </label>
        <select id="ff-domain" className="field" value={f.domain} onChange={(e) => set('domain', e.target.value)}>
          <option value="">Domain: all</option>
          {(v?.domains ?? []).map((d) => (
            <option key={d.name} value={d.name}>
              {d.name} ({d.features})
            </option>
          ))}
        </select>
        <label className="sr" htmlFor="ff-status">
          Status
        </label>
        <select id="ff-status" className="field" value={f.status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Status: all</option>
          <option value="shipped">Shipped</option>
          <option value="in-progress">In progress</option>
          <option value="planned">Planned</option>
        </select>
        <label className="sr" htmlFor="ff-edition">
          Edition
        </label>
        <select id="ff-edition" className="field" value={f.edition} onChange={(e) => set('edition', e.target.value)}>
          <option value="">Edition: all</option>
          {/* the edition is a free word of the project's manifest (attributes.edition): the choices are the ones the features have */}
          {[...new Set([...(v?.domains ?? []).flatMap((d) => d.rows.map((r) => r.edition)), f.edition])].filter((e) => e !== '').sort().map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
        <label className="tgl">
          <input type="checkbox" className="cb" checked={f.bugs} onChange={(e) => set('bugs', e.target.checked)} /> Has open bugs
        </label>
        <label className="tgl">
          <input type="checkbox" className="cb" checked={f.work} onChange={(e) => set('work', e.target.checked)} /> Has work
        </label>
        <label className="tgl">
          <input type="checkbox" className="cb" checked={f.noHelp} onChange={(e) => set('noHelp', e.target.checked)} /> No help page
        </label>
        {active && (
          <button type="button" className="btn small quiet" onClick={() => setF(NONE)}>
            Clear filters
          </button>
        )}
        <span className="sub" role="status" data-testid="features-count">
          {v && matches ? `${matches.n} of ${v.total} features` : ''}
        </span>
      </div>
      {!v && !err && <p className="muted">Reading the features…</p>}
      {v && matches && matches.n === 0 && (
        <div className="x-box" style={{ padding: 16 }}>
          <p className="empty" style={{ padding: 0 }}>
            No feature matches. Clear a filter, or look for a shorter word.
          </p>
        </div>
      )}
      {v && matches && matches.n > 0 && (
        <>
          <div className="frow fhead" aria-hidden="true">
            <span>Feature</span>
            <span>What it does</span>
            <span>Status</span>
            <span>Edition</span>
            <span>Open bugs</span>
            <span>Work</span>
            <span title="All linked documents, any kind">Documents</span>
            <span>Notes</span>
          </div>
          {v.domains
            .filter((d) => matches.by.has(d.name))
            .map((d) => (
              <Group key={d.name} d={d} active={active} shown={matches.by.get(d.name)!} open={active || openSet.has(d.name)} onToggle={() => toggle(d.name)} />
            ))}
        </>
      )}
    </div>
  );
}

/* ───────────────────────── one feature ───────────────────────── */

function FeatureDetail({ id }: { id: string }) {
  const { version, ro, write } = useStore();
  const [p, setP] = useState<FeaturePage | null | undefined>(undefined);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let dead = false;
    loadFeature(id).then(
      (x) => !dead && (setP(x), setErr('')),
      (e: unknown) => !dead && setErr(e instanceof Error ? e.message : 'The feature could not be read.'),
    );
    return () => {
      dead = true;
    };
  }, [id, version, tick]);
  const doc = async (path: string, verdict: 'confirmed' | 'dismissed') => {
    const r = await write('setFeatureDocument', { feature: id, repo: null, path, verdict }, () => ({ lead: verdict === 'confirmed' ? 'Confirmed.' : 'Dismissed.', text: ` ${path} ${verdict === 'confirmed' ? 'documents' : 'is not a document of'} ${id}.`, hist: true }));
    if (!r.ok) setErr(r.message);
    else setTick((t) => t + 1);
  };
  const mapSlug = async (record: string, slug: string | null) => {
    const r = await write('setInitiativeRepoSlug', { id: record, slug }, () => ({ lead: 'Done.', text: slug ? ` ${record} is the tracker initiative of the registry's ${slug}.` : ` The mapping of ${record} is removed.`, hist: true }));
    if (!r.ok) setErr(r.message);
    else setTick((t) => t + 1);
  };
  if (err && !p) return <div className="page r4 r4f"><p className="err" role="alert">{err}</p></div>;
  if (p === undefined) return <div className="page r4 r4f"><p className="muted" role="status">Reading the feature…</p></div>;
  if (p === null)
    return (
      <div className="page r4 r4f">
        <p>No feature {id}. <a href={hashOf('features')}>All features</a></p>
      </div>
    );
  const linked = p.documents.filter((d) => d.state !== 'suggested');
  const sug = p.documents.filter((d) => d.state === 'suggested');
  const touch = (list: FeaturePage['bugs'], hrefOf: (x: string) => string, empty: string) => (
    <ul className="byrel">
      {list.map((b) => (
        <li key={b.id}>
          <a href={hrefOf(b.id)}>{cleanText(b.title)}</a> <span className="muted">{cleanText(b.detail)}{b.reach !== 'direct' ? ` · ${b.reach === 'ownerPackage' ? 'owner package' : b.reach}` : ''}</span>
        </li>
      ))}
      {!list.length && <li className="empty">{empty}</li>}
    </ul>
  );
  const f = p.files;
  return (
    <div className="page r4 r4f">
      <a className="back btn quiet small" href={hashOf('features')}>
        &#8592; Features
      </a>
      <h1 className="vh1 ttl" style={{ marginTop: 8 }}>
        <span className="mono">{p.id}</span>
      </h1>
      <p className="sub" style={{ maxWidth: '80ch' }}>
        {cleanText(p.description)}
      </p>
      {/* D4: the registry import keeps the first 600 characters of a description (a size bound); a cut text says so and where the rest is */}
      {p.description.length >= 599 && p.description.endsWith('…') && (
        <p className="hint" data-testid="description-cut">
          The tracker keeps the first 600 characters of a description. The whole text is in the project's features manifest (sources.features.path, .dragsilk/features.json by default) at {p.ref}.
        </p>
      )}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="box sum">
        <dl>
          <dt>Domain</dt>
          <dd>{p.domain}</dd>
        </dl>
        <dl>
          <dt>Package</dt>
          <dd className="mono">{cleanText(p.package)}</dd>
        </dl>
        <dl>
          <dt>Status</dt>
          <dd>
            <StatusChip s={p.status} />
            {p.since && <span className="muted"> since {p.since}</span>}
          </dd>
        </dl>
        <dl>
          <dt>Edition</dt>
          <dd>
            <EditionChip e={p.edition} />
          </dd>
        </dl>
      </div>
      {(p.noHelpPage || p.notes.length > 0) && (
        <p>
          {p.noHelpPage && <span className="chip warnc">no help page</span>} {p.notes.map((n) => <span key={n} className="chip warnc">{cleanText(n)}</span>)}
        </p>
      )}
      <h2 className="sec-h">Files it covers</h2>
      {f.pattern + f.package + f.shared > 0 ? (
        <dl className="reach">
          <dt>By pattern</dt>
          <dd>
            <b>{plural(f.pattern, 'file')}</b> match{f.pattern === 1 ? 'es' : ''} {p.patterns.length ? `its ${plural(p.patterns.length, 'file pattern')}: ` : 'no pattern: it lists none'}
            {p.patterns.map((x, i) => (
              <span key={x.glob}>
                {i > 0 && <span className="fsep">, </span>}
                <code className="mono glob">{x.glob}</code> ({x.files})
              </span>
            ))}
            .
          </dd>
          <dt>In its owner package</dt>
          <dd>
            <b>{plural(f.package, 'file')}</b> in {p.packages.map((x) => x.name).join(', ') || 'its package'} that no pattern names.
          </dd>
          <dt>Through shared code</dt>
          <dd>
            <b>{plural(f.shared, 'file')}</b> used by more than {f.sharedLimit} features: folded away on the other pages, but they reach this feature.
          </dd>
        </dl>
      ) : (
        <p className="sub">
          {p.patterns.length ? (
            <>
              {plural(p.patterns.length, 'file pattern')}:{' '}
              {p.patterns.map((x, i) => (
                <span key={x.glob}>
                  {i > 0 && <span className="fsep">, </span>}
                  <code className="mono glob">{x.glob}</code>
                </span>
              ))}
              .{' '}
            </>
          ) : (
            'No file pattern. '
          )}
          It matches no file.
        </p>
      )}
      {f.sample.length > 0 && (
        <details className="d4">
          <summary>Show {f.sample.length} of the files</summary>
          <ul className="cl">
            {f.sample.map((x) => (
              <li key={x} className="mono">
                {cleanText(x)}
              </li>
            ))}
          </ul>
        </details>
      )}
      <h2 className="sec-h">Documents</h2>
      <ul className="byrel">
        {linked.map((d) => (
          <li key={d.path}>
            <span className="chip">{DOC_KIND_WORD[d.type] ?? d.type}</span> <span className="mono">{cleanText(d.path)}{d.anchor ? `#${cleanText(d.anchor)}` : ''}</span>{' '}
            <span className="muted">{d.note ? cleanText(d.note) : d.source === 'person' ? 'you confirmed it' : `from the ${d.source}`}</span>
          </li>
        ))}
        {!linked.length && <li className="empty">No linked document.</li>}
      </ul>
      {sug.length > 0 && (
        <>
          <h3 className="sub-h">Suggested ({sug.length})</h3>
          <p className="hint">These documents name the feature id. They stay suggestions until you confirm them or the registry lists them.</p>
          <ul className="byrel">
            {sug.map((d) => (
              <li key={d.path}>
                <span className="chip">{DOC_KIND_WORD[d.type] ?? d.type}</span> <span className="mono">{cleanText(d.path)}</span> <span className="muted">the document names this feature, nobody confirmed it</span>
                {!ro && (
                  <>
                    {' '}
                    <button type="button" className="btn small" onClick={() => void doc(d.path, 'confirmed')}>
                      Confirm<span className="sr"> {d.path} documents {p.id}</span>
                    </button>{' '}
                    <button type="button" className="btn small quiet" onClick={() => void doc(d.path, 'dismissed')}>
                      Dismiss<span className="sr"> {d.path}</span>
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <ResearchSection id={p.id} kind="feature" name={p.id} rows={p.research} />
      <div className="two">
        <section>
          <h2 className="sec-h">Commands and agent tool</h2>
          <ul className="byrel">
            {p.commands.map((c) => (
              <li key={c.name} className="mono">
                {c.name}
                {c.shared ? <span className="muted"> (shared)</span> : ''}
              </li>
            ))}
            {!p.commands.length && <li className="empty">No command is linked.</li>}
          </ul>
          <p className="sub" style={{ marginTop: 6 }}>
            {p.agent.state === 'owed' ? `Agent tool owed${p.agent.tool ? `: ${p.agent.tool}` : ''}.` : p.agent.state === 'never' ? `No agent tool wanted${p.agent.reason ? `: ${cleanText(p.agent.reason)}` : ''}.` : p.agent.state === 'built' ? `Agent tool: ${p.agent.tool ?? 'built'}.` : 'No agent tool is listed as owed or refused.'}
          </p>
        </section>
        <section>
          <h2 className="sec-h">Initiative</h2>
          <p className="sub">
            {p.initiative.state === 'confirmed' && p.initiative.record ? (
              <>
                <a href={stableHash(p.initiative.record)}>{cleanText(p.initiative.title ?? p.initiative.record)}</a> <span className="muted">(registry initiative <span className="mono">{p.initiative.slug}</span>{p.slice ? `, slice ${p.slice}` : ''})</span>
              </>
            ) : p.initiative.state === 'suggested' && p.initiative.record ? (
              <>
                Registry initiative <span className="mono">{p.initiative.slug}</span>. Looks like <a href={stableHash(p.initiative.record)}>{cleanText(p.initiative.title ?? p.initiative.record)}</a>: not confirmed.{' '}
                {!ro && (
                  <button type="button" className="btn small" onClick={() => void mapSlug(p.initiative.record!, p.initiative.slug)}>
                    Confirm<span className="sr"> {p.initiative.record} is the initiative {p.initiative.slug}</span>
                  </button>
                )}
              </>
            ) : p.initiative.slug ? (
              <>
                Registry initiative <span className="mono">{p.initiative.slug}</span>
                {p.slice ? `, slice ${p.slice}` : ''}. <span className="muted">Not mapped to a tracker initiative yet: it is shown as text.</span>
              </>
            ) : (
              <span className="muted">No initiative: the feature is built and settled.</span>
            )}
          </p>
        </section>
      </div>
      <div className="two">
        <section>
          <h2 className="sec-h">Open bugs ({p.bugs.length})</h2>
          {touch(p.bugs, (x) => hashOf('bugs', x), 'No open bug reaches this feature.')}
        </section>
        <section>
          <h2 className="sec-h">Work ({p.work.length})</h2>
          {touch(p.work, (x) => hashOf('work', x), 'No work found for it.')}
        </section>
      </div>
      <h2 className="sec-h">Commits</h2>
      <p className="sub">{p.commits > 0 ? `${plural(p.commits, 'commit')} on tracked branches touched its files. Open a work item to see its commits.` : 'No commit on a tracked branch touched its files yet.'}</p>
      <p className="hint">Read from the registry at {p.ref} ({p.sha.slice(0, 7)}).</p>
    </div>
  );
}

export function FeaturesPage() {
  const route = useRoute();
  return <div className="r3">{route.id ? <FeatureDetail id={route.id} /> : <FeaturesList />}</div>;
}

/* ───────────────────────── the Features line on a record ───────────────────────── */

/** The feature ids of a reach; what is not listed opens with "and N more" (D4: no text is cut without a control that shows it). */
function Names({ list, n, what }: { list: RecordFeatures['direct']; n: number; what: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, n);
  return (
    <>
      {shown.map((f, i) => (
        <span key={f.id}>
          {i > 0 && <span className="fsep">, </span>}
          <a href={hashOf('features', f.id)} className="mono" title={cleanText(f.description)}>
            {f.id}
          </a>
        </span>
      ))}
      {list.length > n && (
        <>
          {' '}
          <button type="button" className="lnk more-t" aria-expanded={all} onClick={() => setAll((x) => !x)}>
            {all ? 'show fewer' : `and ${list.length - n} more`}
            <span className="sr"> {what}</span>
          </button>
        </>
      )}
    </>
  );
}

/** The features a bug, item, work item or initiative reaches: direct first, then the owner package folded, then only a count of the shared ones. */
export function FeaturesLine({ id, bare }: { id: string; bare?: boolean }) {
  const { version } = useStore();
  const [d, setD] = useState<RecordFeatures | null | undefined>(undefined);
  useEffect(() => {
    let dead = false;
    loadRecordFeatures(id).then(
      (x) => !dead && setD(x),
      () => !dead && setD(null),
    );
    return () => {
      dead = true;
    };
  }, [id, version]);
  if (d === undefined) return bare ? null : <p className="muted fline" role="status">Reading the features…</p>;
  if (d === null) return null;
  const none = !d.direct.length && !d.package.length && !d.shared;
  const inner = none ? (
    <p className="sub">No feature found for the files this touches.</p>
  ) : (
    <>
      {/* G7 / O20: the three reaches apart, each said in words */}
      <p className="flsum">
        <b>{plural(d.direct.length, 'feature')} reached directly</b>
        {d.package.length > 0 ? `, ${d.package.length} more in the owner package` : ''}
        {d.shared > 0 ? `, ${d.shared} through shared code` : ''}.
      </p>
      {d.direct.length > 0 ? (
        <p className="flinex">
          <b>Directly:</b> <Names list={d.direct} n={10} what="features reached directly" /> <span className="muted">(a file these touch is one the feature itself names)</span>
        </p>
      ) : (
        <p className="sub">No feature is reached directly.</p>
      )}
      {d.package.length > 0 && (
        <details className="d4">
          <summary>
            {plural(d.package.length, 'more feature')} in the owner package
          </summary>
          <p className="hint">The owner package is the package the touched files live in. These features belong to it, but none of them names a touched file.</p>
          <p className="ftl2"><Names list={d.package} n={40} what="features of the owner package" /></p>
        </details>
      )}
      {d.shared > 0 && (
        <p className="muted fline">
          Through shared code: {plural(d.shared, 'feature')}. A touched file is used by more than {d.sharedLimit} features, so each of them is reached, and they are not listed.
        </p>
      )}
    </>
  );
  if (bare) return <div className="fline-b r4">{inner}</div>;
  return (
    <section className="fts r4 r4-sec" aria-labelledby={`fts-${id}`}>
      <div className="r4-ph">
        <h2 id={`fts-${id}`}>Features</h2>
      </div>
      {inner}
    </section>
  );
}
