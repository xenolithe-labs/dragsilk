import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { CopyLink } from './RecordPage.tsx';
import type { Evidence as Ev, StateResponse } from '../../../src/lib/types.ts';
import { ApiError, fileAvailable, fileUrl, readOnly, uploadEvidence } from '../api.ts';
import { go, goReplace, hashOf, stableHash, useRoute } from '../hash.ts';
import { BelongsEditor, shownIds } from '../attach.tsx';
import { useStore } from '../store.tsx';
import { usePhone } from '../phone.tsx';
import { fmtLocal } from '../util.ts';
import { titleOf } from '../words.ts';
import { TextFile } from '../textfile.tsx';
import { AskLine, Empty, Glyph, Kbd, Notice, PendingChip, TW, plural } from '../ui.tsx';

const KIND_WORD: Record<string, string> = { picture: 'Picture', video: 'Video', report: 'Report', other: 'File' };
const textual = (f: string): boolean => /\.(txt|md|log|csv|json)$/i.test(f);

/** HEAD each evidence file once, so a file that was moved or cleared says so. */
function useMissing(list: Ev[]): Set<string> {
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const key = list.map((e) => e.file).join('|');
  useEffect(() => {
    if (readOnly) return;
    let dead = false;
    void Promise.all(
      list.map(async (e) => {
        try {
          const r = await fetch(fileUrl(e.file), { method: 'HEAD' });
          return r.ok ? null : e.id;
        } catch {
          return null;
        }
      }),
    ).then((ids) => {
      if (!dead) setMissing(new Set(ids.filter((x): x is string => !!x)));
    });
    return () => {
      dead = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return missing;
}

function titleOfRecord(s: StateResponse, id: string): string {
  return s.work.find((w) => w.id === id)?.title ?? s.items.find((i) => i.id === id)?.title ?? s.decisions.find((d) => d.id === id)?.title ?? s.bugs.find((b) => b.id === id)?.title ?? '';
}
function releaseOfRecord(s: StateResponse, id: string): string {
  return s.work.find((w) => w.id === id)?.release ?? s.items.find((i) => i.id === id)?.release ?? s.decisions.find((d) => d.id === id)?.release ?? '';
}

function Tile({ e, current, missing }: { e: Ev; current: boolean; missing: boolean }) {
  const [broken, setBroken] = useState(false);
  const gone = missing || broken || !fileAvailable(e.file) && e.kind === 'picture' && readOnly && false;
  const { state: s } = useStore();
  const mine = s?.pending.some((c) => c.target === e.id) ?? false;
  const inline = e.kind === 'picture' && !gone && fileAvailable(e.file);
  return (
    <a className="tile" href={hashOf('evidence', e.id)} aria-current={current ? true : undefined} aria-label={`${e.title || e.file}, ${KIND_WORD[e.kind]}${gone ? ', file not on disk' : ''}`}>
      <span className={`im${gone ? ' miss' : ''}`}>
        {gone ? (
          'file not on disk'
        ) : inline ? (
          <img src={fileUrl(e.file)} alt="" loading="lazy" onError={() => setBroken(true)} />
        ) : e.kind === 'video' ? (
          <>
            <span className="play" />
            video
          </>
        ) : (
          KIND_WORD[e.kind]!.toLowerCase()
        )}
      </span>
      <span className="nm" title={e.title || e.file}>
        {e.title || e.file}
      </span>
      {gone ? (
        <span className="miss-t">
          <Glyph k="not-run" /> Missing: moved or cleared
        </span>
      ) : (
        <span className="muted">
          {e.kind} · added by {e.added_by === 'owner' ? 'you' : 'an agent'}
          {!fileAvailable(e.file) && readOnly ? ' · listed by name only' : ''}
        </span>
      )}
      {mine && <PendingChip />}
    </a>
  );
}

function Viewer({ e, s, missing, group, onBack }: { e: Ev; s: StateResponse; missing: boolean; group: Ev[]; onBack: () => void }) {
  const { edit, ro, busy } = useStore();
  const [title, setTitle] = useState(e.title);
  const [link, setLink] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [fix, setFix] = useState(false);
  useEffect(() => {
    setFix(false);
    setLink('');
    setText(null);
    setCopied(false);
  }, [e.id]);
  useEffect(() => setTitle(e.title), [e.id, e.title]);
  const gone = missing || !fileAvailable(e.file);
  useEffect(() => {
    if (e.kind !== 'report' || !textual(e.file) || gone) return;
    let dead = false;
    fetch(fileUrl(e.file))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('x'))))
      .then((t) => !dead && setText(t.length > 200_000 ? `${t.slice(0, 200_000)}\n... (cut: open the file to read the rest)` : t))
      .catch(() => !dead && setText(null));
    return () => {
      dead = true;
    };
  }, [e.id, e.file, e.kind, gone]);
  const i = group.findIndex((x) => x.id === e.id);
  useEffect(() => {
    const on = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
      if (ev.key === 'ArrowLeft' && group[i - 1]) goReplace('evidence', group[i - 1]!.id);
      if (ev.key === 'ArrowRight' && group[i + 1]) goReplace('evidence', group[i + 1]!.id);
      if (ev.key === 'Escape') onBack();
      if (ev.key === 'Enter' && !t?.closest('button,a') && !gone) go('evidence', e.id, { large: '1' });
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [group, i, onBack, e.file, gone]);
  const ids = useMemo(() => [...s.work.map((w) => w.id), ...s.items.map((x) => x.id), ...s.decisions.map((d) => d.id)], [s]);
  const saveTitle = () => edit({ action: 'evidence.edit', id: e.id, title: title.trim() });
  const addLink = async () => {
    const v = link.trim();
    if (v && !e.links.includes(v) && (await edit({ action: 'evidence.edit', id: e.id, links: [...e.links, v] }))) setLink('');
  };
  const path = `data/evidence/files/${e.file}`;
  const mine = s.pending.filter((c) => c.target === e.id);
  return (
    <aside className="ev-v" aria-label="Opened file">
      <div className="ev-vh">
        <button className="btn quiet ev-back" type="button" onClick={onBack}>
          &#8592; Back to the files
        </button>
        <h2 className="h2" style={{ flex: 1, overflowWrap: 'anywhere' }}>
          {e.title || e.file}
        </h2>
        <button className="btn quiet ev-close" type="button" aria-label="Close the viewer" onClick={onBack}>
          Close <Kbd k="Esc" />
        </button>
      </div>
      {mine.length > 0 && <PendingChip text="changed by you, not picked up" />}
      <div className="big">
        {gone ? (
          <span>
            <Glyph k="not-run" /> This file is not on disk{readOnly ? ' in this snapshot' : ''}. It may have been moved or cleared.
          </span>
        ) : e.kind === 'picture' ? (
          <img src={fileUrl(e.file)} alt={e.title || e.file} />
        ) : e.kind === 'video' ? (
          <video src={fileUrl(e.file)} controls preload="metadata" />
        ) : text !== null ? (
          <TextFile file={e.file} text={text} />
        ) : (
          <span>This {KIND_WORD[e.kind]!.toLowerCase()} opens in its own tab.</span>
        )}
      </div>
      <div className="vbtns">
        {!gone && !readOnly && (
          <>
            <a className="btn primary" href={hashOf('evidence', e.id, { large: '1' })}>
              Open large <Kbd k="Enter" />
            </a>
            <a className="btn" href={fileUrl(e.file)} download={e.file}>
              Open the file
            </a>
          </>
        )}
        <button
          className="btn"
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(path).then(() => setCopied(true));
          }}
        >
          {copied ? 'Path copied' : 'Copy the path'}
        </button>
        <CopyLink id={e.id} />
      </div>
      <dl className="kv">
        <dt>Belongs to</dt>
        <dd>
          {e.links.length === 0 && <span className="muted">nothing yet</span>}
          {e.links.map((l) => (
            <span key={l} className="linkpill">
              <a href={stableHash(l)}>{l}</a>
              {e.options?.filter((o) => o.decision === l).map((o) => <span key={o.option} className="muted"> · option {o.option}</span>)}
              {releaseOfRecord(s, l) && <span className="muted"> · release {releaseOfRecord(s, l)}</span>}
              {!ro && (
                <button className="btn quiet small" type="button" aria-label={`Remove the link to ${l}`} disabled={busy > 0} onClick={() => void edit({ action: 'evidence.edit', id: e.id, links: e.links.filter((x) => x !== l) })}>
                  Remove
                </button>
              )}
            </span>
          ))}
        </dd>
        <dt>Kind</dt>
        <dd>
          {e.kind}, {(e.file.split('.').pop() ?? '').toUpperCase()}
        </dd>
        <dt>Added</dt>
        <dd>
          by {e.added_by === 'owner' ? 'you' : `the ${e.added_by} agent`}, {fmtLocal(e.at)} · {Math.max(1, Math.round(e.bytes / 1024))} KB
        </dd>
        <dt>File</dt>
        <dd className="mono">{e.file}</dd>
      </dl>
      {ro ? (
        <AskLine id={e.id} />
      ) : (
        <form
          className="evform"
          onSubmit={(ev) => {
            ev.preventDefault();
            void saveTitle();
          }}
        >
          <label className="lbl" htmlFor="et">
            Title
          </label>
          <div className="row">
            <input id="et" className="field grow" value={title} onChange={(x) => setTitle(x.target.value)} />
            <button className="btn" type="submit" disabled={busy > 0 || !title.trim() || title.trim() === e.title}>
              Save the title
            </button>
          </div>
          <div className="row">
            <button className="btn" type="button" aria-expanded={fix} onClick={() => setFix((f) => !f)}>
              Change where this belongs
            </button>
          </div>
        </form>
      )}
      {fix && !ro && <BelongsEditor e={e} s={s} />}
      {group.length > 1 && (
        <div className="warnbox quiet-box">
          <span>
            <Kbd k="←" /> <Kbd k="→" /> previous or next file in this group ({i + 1} of {group.length})
          </span>
        </div>
      )}
    </aside>
  );
}

function Large({ e, onBack }: { e: Ev; onBack: () => void }) {
  const gone = !fileAvailable(e.file);
  const [full, setFull] = useState(false);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (e.kind !== 'report' || !textual(e.file) || gone) return;
    fetch(fileUrl(e.file)).then((r) => (r.ok ? r.text() : Promise.reject(new Error('x')))).then(setText).catch(() => setText(null));
  }, [e.file, e.kind, gone]);
  useEffect(() => {
    const on = (ev: KeyboardEvent) => ev.key === 'Escape' && onBack();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onBack]);
  useEffect(() => {
    const h = document.querySelector<HTMLElement>('.ev-large h1');
    h?.focus({ preventScroll: true });
  }, [e.id]);
  return (
    <div className="ev-large">
      <div className="ev-lh">
        <button className="btn" type="button" onClick={onBack}>
          &#8592; Back to the file <Kbd k="Esc" />
        </button>
        <h1 className="h2" tabIndex={-1} style={{ flex: 1, overflowWrap: 'anywhere' }}>
          {e.title || e.file}
        </h1>
        {e.kind === 'picture' && !gone && (
          <button className="btn" type="button" aria-pressed={full} onClick={() => setFull(!full)}>
            {full ? 'Fit to the view' : 'Full size'}
          </button>
        )}
        {!gone && !readOnly && (
          <a className="btn" href={fileUrl(e.file)} target="_blank" rel="noreferrer noopener">
            Open the file
          </a>
        )}
      </div>
      <div className={`ev-lb${full ? ' full' : ''}`}>
        {gone ? (
          <p className="empty">This file is not on disk. It may have been moved or cleared.</p>
        ) : e.kind === 'picture' ? (
          <img
            src={fileUrl(e.file)}
            alt={e.title || e.file}
            tabIndex={0}
            title={full ? 'Click to fit the view' : 'Click for full size'}
            onClick={() => setFull(!full)}
            onKeyDown={(k) => (k.key === 'Enter' || k.key === ' ') && (k.preventDefault(), setFull(!full))}
          />
        ) : e.kind === 'video' ? (
          <video src={fileUrl(e.file)} controls preload="metadata" />
        ) : text !== null ? (
          <TextFile file={e.file} text={text} />
        ) : (
          <p className="empty">This file opens in its own tab: use Open the file.</p>
        )}
      </div>
    </div>
  );
}

export function Evidence() {
  const { state: s, ro, refresh, setError, busy } = useStore();
  const route = useRoute();
  const phone = usePhone();
  const [kind, setKind] = useState('');
  const [rec, setRec] = useState('');
  const [rel, setRel] = useState('');
  const [search, setSearch] = useState('');
  const [belongs, setBelongs] = useState('');
  const [upTitle, setUpTitle] = useState('');
  const [over, setOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [done, setDone] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(() => (document.querySelector('.wrap')?.clientWidth ?? 1000) > 640);
  const fileRef = useRef<HTMLInputElement>(null);
  const list = s?.evidence ?? [];
  const missing = useMissing(list);

  const filtered = useMemo(() => {
    if (!s) return [];
    const q = search.trim().toLowerCase();
    return list.filter(
      (e) =>
        (!kind || (kind === 'report' ? e.kind === 'report' || e.kind === 'other' : e.kind === kind)) &&
        (!rec || e.links.includes(rec)) &&
        (!rel || e.links.some((l) => releaseOfRecord(s, l) === rel)) &&
        (!q || (e.title + ' ' + e.file).toLowerCase().includes(q)),
    );
  }, [s, list, kind, rec, rel, search]);

  const groups = useMemo(() => {
    const m = new Map<string, Ev[]>();
    for (const e of filtered) {
      const k = e.links[0] ?? '';
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0])));
  }, [filtered]);

  const upload = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setUploading(true);
      setDone('');
      let n = 0;
      let lastId = '';
      try {
        for (const f of files) {
          lastId = (await uploadEvidence(f, belongs ? [belongs] : [], files.length === 1 ? upTitle.trim() : '')).id;
          n++;
        }
        setDone(`Added ${plural(n, 'file')}${belongs ? ` to ${belongs}` : ', not linked to anything yet (open it to link it)'}.`);
        setUpTitle('');
        if (lastId && location.hash.startsWith('#/evidence')) go('evidence', lastId); // the side pane shows the file just added
      } catch (e) {
        setError(`${n ? `Added ${plural(n, 'file')}, then stopped. ` : ''}${e instanceof ApiError ? e.message : 'The upload failed.'}`);
      } finally {
        setUploading(false);
        await refresh();
      }
    },
    [belongs, upTitle, refresh, setError],
  );

  if (!s) return null;
  const count = (f: (e: Ev) => boolean) => list.filter(f).length;
  const sel = list.find((e) => e.id === route.id);
  const group = sel ? (groups.find((g) => g[1].some((e) => e.id === sel.id))?.[1] ?? [sel]) : [];
  const relsWithEv = [...new Set(list.flatMap((e) => e.links.map((l) => releaseOfRecord(s, l)).filter(Boolean)))].sort();
  const onDrop = (ev: DragEvent) => {
    ev.preventDefault();
    setOver(false);
    void upload([...ev.dataTransfer.files]);
  };
  const back = () => go('evidence');
  const reading = !!route.id;
  if (route.q['large'] && sel) return <Large e={sel} onBack={() => go('evidence', sel.id)} />;
  return (
    <div className={`ev${reading ? ' reading' : ''}`}>
      <aside className="ev-f" aria-label="Filters">
        <details className="ev-fd" open={filtersOpen} onToggle={(e) => setFiltersOpen(e.currentTarget.open)}>
        <summary>
          <TW />
          Filters{kind || rec || rel ? ' (on)' : ''}
        </summary>
        <div>
          <h2 className="ph">What</h2>
          <ul>
            {[
              ['', 'Everything', list.length],
              ['picture', 'Pictures', count((e) => e.kind === 'picture')],
              ['video', 'Videos', count((e) => e.kind === 'video')],
              ['report', 'Reports', count((e) => e.kind === 'report' || e.kind === 'other')],
            ].map(([k, l, n]) => (
              <li key={String(k)}>
                <a
                  href="#filter"
                  aria-current={kind === k ? true : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    setKind(String(k));
                  }}
                >
                  <span>{l}</span>
                  <span className="muted">{n}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2 className="ph">Of work item</h2>
          <ul>
            {s.work.map((w) => (
              <li key={w.id}>
                <a
                  href="#filter"
                  aria-current={rec === w.id ? true : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    setRec(rec === w.id ? '' : w.id);
                  }}
                >
                  <span className="ell" title={w.id}>{w.title} ({w.id})</span>
                  <span className="muted">{count((x) => x.links.includes(w.id))}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
        {relsWithEv.length > 0 && (
          <div>
            <h2 className="ph">Release</h2>
            <ul>
              {relsWithEv.map((r) => (
                <li key={r}>
                  <a
                    href="#filter"
                    aria-current={rel === r ? true : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      setRel(rel === r ? '' : r);
                    }}
                  >
                    <span>{r}</span>
                    <span className="muted">{count((x) => x.links.some((l) => releaseOfRecord(s, l) === r))}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
        </details>
      </aside>
      <div className="ev-m">
        <div className="ev-mh">
          <h1 className="h1 ls-h" style={{ flex: 1 }}>
            Evidence
          </h1>
          <label className="sr" htmlFor="sq">
            Search file names
          </label>
          <input id="sq" className="field search" placeholder="Search file names" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {phone && (
          <div className="fbar" role="group" aria-label="What">
            {([['', 'All', list.length], ['picture', 'Pictures', count((e) => e.kind === 'picture')], ['video', 'Videos', count((e) => e.kind === 'video')], ['report', 'Reports', count((e) => e.kind === 'report' || e.kind === 'other')]] as [string, string, number][]).map(([k, l, n]) => (
              <button key={k || 'all'} className="pill" type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
                {l} <b>{n}</b>
              </button>
            ))}
          </div>
        )}
        {!ro && s.work.length === 0 ? null : !ro ? (
          <div
            className={`drop${over ? ' over' : ''}`}
            role="group"
            aria-label="Add evidence"
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
          >
            <span>{phone ? <b>Add a picture or video.</b> : <b>Drop files here</b>}{phone ? ' Pick the work item it belongs to first.' : ', or choose them. Pick the work item they belong to first.'}</span>
            <label className="lbl" htmlFor="rec">
              Belongs to
            </label>
            <select id="rec" className="field" value={belongs} onChange={(e) => setBelongs(e.target.value)}>
              <option value="">pick a work item</option>
              {s.work.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.title} ({w.id})
                </option>
              ))}
            </select>
            <label className="lbl" htmlFor="uptitle">
              Title
            </label>
            <input id="uptitle" className="field" placeholder="default: the file name (one file)" value={upTitle} onChange={(e) => setUpTitle(e.target.value)} />
            <input ref={fileRef} type="file" multiple {...(phone ? { accept: 'image/*,video/*' } : {})} className="sr" aria-label="Choose files" tabIndex={-1} onChange={(e) => (void upload([...(e.target.files ?? [])]), (e.target.value = ''))} />
            <button className="btn" type="button" disabled={uploading || busy > 0} onClick={() => fileRef.current?.click()}>
              {uploading ? 'Adding...' : phone ? 'Add a picture or video' : 'Choose files'}
            </button>
            {done && (
              <span className="done-t" role="status">
                {done}
              </span>
            )}
          </div>
        ) : (
          <AskLine id="the work item the file belongs to" />
        )}
        {list.length === 0 && (
          <Notice title="No evidence yet">An agent adds a picture, a recording or a report with <span className="mono">dragsilk evidence</span>{!ro && s.work.length > 0 ? ', or you drop a file above' : ''}.</Notice>
        )}
        {list.length > 0 && filtered.length === 0 && <Empty>No file matches these filters.</Empty>}
        {groups.map(([k, es]) => (
          <section key={k || 'none'} className="evg" aria-label={k || 'Not linked to anything'}>
            <h2>
              {k ? <a href={stableHash(k)}>{k}</a> : <span>Not linked to anything</span>}
              <span className="muted">
                {titleOfRecord(s, k)}
                {titleOfRecord(s, k) ? ' · ' : ''}
                {plural(es.length, 'file')}
              </span>
            </h2>
            <div className="tg">
              {es.map((e) => (
                <Tile key={e.id} e={e} current={e.id === route.id} missing={missing.has(e.id)} />
              ))}
            </div>
          </section>
        ))}
        {s.work.filter((w) => !list.some((e) => e.links.includes(w.id)) && (rec === w.id)).map((w) => (
          <p key={w.id} className="empty boxed">
            No evidence yet for {w.id}. An agent adds some with <span className="mono">dragsilk evidence</span>, or you drop a file here.
          </p>
        ))}
      </div>
      {reading &&
        (sel ? (
          <Viewer e={sel} s={s} missing={missing.has(sel.id)} group={group} onBack={back} />
        ) : (
          <aside className="ev-v" aria-label="Opened file">
            <Notice title="This file no longer exists" action={<button className="btn" type="button" onClick={back}>Back to the files</button>}>
              No evidence named <span className="mono">{route.id}</span> is known now.
            </Notice>
          </aside>
        ))}
      {!reading && (
        <aside className="ev-v ev-empty" aria-label="Opened file">
          <Empty>Open a file to see it large.</Empty>
        </aside>
      )}
    </div>
  );
}
