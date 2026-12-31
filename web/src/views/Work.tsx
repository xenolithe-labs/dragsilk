import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CopyLink } from './RecordPage.tsx';
import { STAGES } from '../../../src/lib/types.ts';
import type { Check, Evidence, StateResponse, Work as WorkRecord, WorkRow } from '../../../src/lib/types.ts';
import { getRecord, fileAvailable, fileUrl, type RecordResponse, type TextRecord } from '../api.ts';
import { answeredByYou, checkCounts, decisionAnswered, workGroups, stageNo, stageWord, updatedWords, waitingOnAgentReply, youWait } from '../derive.ts';
import { answeredWords, turnReason, turnTime } from '../../../src/lib/turns.ts';
import { scrollWithin } from '../util.ts';
import { go, hashOf, goReplace, useRoute, withQuery } from '../hash.ts';
import { FactsBlock, FactsLine, TagNotices } from './WorkFacts.tsx';
import { Attachments, LargeView, evidenceOf, focusTile } from '../attach.tsx';
import { ArchiveTail } from './Archive.tsx';
import { AddToItem } from './AddToItem.tsx';
import { usePhone } from '../phone.tsx';
import { PhoneCommentBar } from './PhoneRecord.tsx';
import { CommentsBlock } from './r4comments.tsx';
import { FeaturesLine } from './r4features.tsx';
import { CardThumb } from './r4card.tsx';
import { useTruncated } from './r4more.tsx';
import { ResearchSection } from './r4research.tsx';
import { releaseName } from '../relname.ts';
import { useRecordBody, useStore } from '../store.tsx';
import { AskLine, CheckSummary, Empty, Glyph, Kbd, Linkify, Md, PendingChip, ReleaseChip, SevChip, StatusChip, TW, Track, workStatus } from '../ui.tsx';

const DEVIATIONS = 'Deviations for the owner';

function WorkRowView({ w, s, current }: { w: WorkRow; s: StateResponse; current: boolean }) {
  const ans = answeredByYou(s, w);
  const st = ans ? { k: 'done' as const, label: 'Answered by you, not picked up' } : workStatus(w);
  const upd = updatedWords(s, w);
  const dev = w.sections.includes(DEVIATIONS);
  const done = w.state === 'done' || w.state === 'dropped';
  const phone = usePhone();
  const titleRef = useRef<HTMLSpanElement>(null);
  const [whole, setWhole] = useState(false); // D4: a title the row cuts with an ellipsis shows the rest on "more"
  const cut = useTruncated(titleRef, whole, w.title) && !phone;
  return (
    <li className={whole ? 'wr-whole' : undefined}>
      <a className={`wr${done ? ' dim' : ''}`} href={hashOf('work', w.id)} aria-current={current ? true : undefined} aria-label={`${w.title}, ${st.label}, ${stageWord(w.stage)}`}>
        <span className="t" ref={titleRef}>{w.title}</span>
        <span className="r">
          <StatusChip k={st.k} label={st.label} />
        </span>
        {youWait(s, w) ? (
          <span className="s wait">
            <b>Waiting on you:</b> {w.waiting_note || 'see the item'}
            {w.turn && turnReason(w.turn, turnTime(w.turn.since)) ? ` · ${turnReason(w.turn, turnTime(w.turn.since))}` : ''}
          </span>
        ) : waitingOnAgentReply(w) && w.turn ? (
          <span className="s">
            <b>{turnReason(w.turn, turnTime(w.turn.since)) ?? 'you commented'}</b>
            {w.waiting_note ? ` · ${w.waiting_note}` : ''}
          </span>
        ) : (
          <span className="s">
            {w.agent || 'no agent yet'}
            {w.waiting_note ? ` · ${w.waiting_note}` : ''}
            {upd && (
              <>
                {' · '}
                {upd.stale ? (
                  <b className="stale-w">
                    <Glyph k="not-run" />
                    {upd.text}
                  </b>
                ) : (
                  upd.text
                )}
              </>
            )}
          </span>
        )}
        <span className="r">
          <ReleaseChip release={w.release} />
        </span>
        <span className="s s-line">
          <Track stage={w.stage} state={done ? 'done' : w.state} compact />
          <span>
            {stageWord(w.stage)} · stage {stageNo(w.stage)} of 11
          </span>
          <CheckSummary w={w} />
          {dev && (
            <span className="chip dev-chip" title="This item has a deviation for you">
              <Glyph k="waiting" /> deviation for you
            </span>
          )}
        </span>
        <FactsLine w={w} s={s} />
      </a>
      {cut && (
        <button type="button" className="lnk more-t wr-more" aria-expanded={whole} aria-label={`${whole ? 'Show less of' : 'Show the whole title of'}: ${w.title.slice(0, 40)}`} onClick={() => setWhole((x) => !x)} data-keep>
          {whole ? 'less' : 'more'}
        </button>
      )}
    </li>
  );
}

function Section({ id, title, n, children }: { id: string; title: string; n?: number; children: ReactNode }) {
  return (
    <section className="sec" id={id} aria-labelledby={`${id}-h`}>
      <h2 className="ph" id={`${id}-h`}>
        {title} {n !== undefined && <span className="n">{n}</span>}
      </h2>
      {children}
    </section>
  );
}

const scrollTo = (id: string) => {
  const pin = (document.querySelector<HTMLElement>('.bb-bar')?.offsetHeight ?? 0) + (document.querySelector<HTMLElement>('.dt-pin')?.offsetHeight ?? 0);
  scrollWithin(document.getElementById(id), 'start', pin + 8);
};

function Detail({ id, s }: { id: string; s: StateResponse }) {
  const fetcher = useCallback((i: string) => getRecord(i), []);
  const { data, error, loading } = useRecordBody<RecordResponse>(id, fetcher);
  const row = s.work.find((w) => w.id === id);
  if (!row) return <Gone id={id} />;
  if (error && error.status === 404) return <Gone id={id} />;
  const rec = data && data.kind === 'work' ? (data as TextRecord<'work', WorkRecord>) : null;
  return <DetailBody row={row} rec={rec} s={s} loading={loading} loadError={error?.message ?? null} />;
}

function Gone({ id }: { id: string }) {
  return (
    <div className="dt">
      <div className="notice" role="status">
        <h2 className="h2">This work item no longer exists</h2>
        <p>
          No record named <span className="mono">{id}</span> is in the tracker now. It may have been renamed or removed.
        </p>
        <a className="btn" href={hashOf('work')}>
          Back to the list
        </a>
      </div>
    </div>
  );
}

function DetailBody({ row, rec, s, loading, loadError }: { row: WorkRow; rec: TextRecord<'work', WorkRecord> | null; s: StateResponse; loading: boolean; loadError: string | null }) {
  const { edit, ro, busy } = useStore();
  const roStore = ro;
  const phone = usePhone();
  const route = useRoute();
  const large = route.q['large'] ?? '';
  const st = answeredByYou(s, row) ? { k: 'done' as const, label: 'Answered by you, not picked up' } : workStatus(row);
  const sec = (name: string) => rec?.sections.find((x) => x.name === name)?.text ?? '';
  const notRun = row.checks.filter((c) => c.result === 'not-run');
  const ran = [...row.checks.filter((c) => c.result === 'fail'), ...row.checks.filter((c) => c.result === 'pass')];
  const dev = sec(DEVIATIONS);
  const next = sec('Next step');
  const comments = useMemo(
    () =>
      sec('Comments')
        .split('\n')
        .map((l) => /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d)\s+([^:]+):\s*(.*)$/.exec(l.trim()))
        .filter((m): m is RegExpExecArray => !!m)
        .map((m) => ({ at: m[1]!, by: m[2]!, text: m[3]! })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rec],
  );
  const bugs = row.bugs.map((id) => ({ id, row: s.bugs.find((b) => b.id === id) }));
  const upd = updatedWords(s, row);
  const atts = evidenceOf(s, row.id);
  const briefText = sec('Brief');
  const planText = sec('Plan');
  const logText = [sec('Reports') && `## Reports\n\n${sec('Reports')}`, sec('Log') && `## Log\n\n${sec('Log')}`].filter(Boolean).join('\n\n');
  if (large)
    return (
      <div className="dt">
        <LargeView
          route={route}
          list={atts}
          current={large}
          hostId={row.id}
          hostLabel="this work item"
          backLabel={row.title.length > 40 ? `${row.title.slice(0, 38)}…` : row.title}
          readonly={row.archived === true}
          onClose={() => {
            location.replace(withQuery(route, { large: '' }));
            focusTile(large);
          }}
        />
      </div>
    );
  return (
    <div className="dt">
      <div className="dt-pin">
        {phone && !roStore && !row.archived && <PhoneCommentBar id={row.id} />}
        <h1 className="h1">{row.title}</h1>
        <nav className="dt-nav" aria-label="Sections of this item">
          {[
            ['d-checks', 'Checks'],
            ['d-dev', 'Deviations'],
            ['d-rev', 'Reviews'],
            ['d-brief', 'Brief and plan'],
            ['d-ev', 'Attachments'],
            ['d-cm', 'Comments'],
          ].map(([id, l]) => (
            <button key={id} type="button" onClick={() => scrollTo(id!)}>
              {l}
            </button>
          ))}
        </nav>
      </div>
      <div className="dt-head">
        <div className="ph">
          Work item {row.id} · {row.release ? `release ${releaseName(row.release)}` : <span className="noup">no release</span>} · <CopyLink id={row.id} />
        </div>
        <div className="line">
          <StatusChip k={st.k} label={st.label} />
          <span>
            <Track stage={row.stage} state={row.state === 'done' ? 'done' : row.state} /> <b>{stageWord(row.stage)}</b>{' '}
            <span className="muted">({stageNo(row.stage)} of 11)</span>
          </span>
          {upd && <span className={upd.stale ? 'stale' : 'muted'}>{upd.text}</span>}
        </div>
        {(row.waiting_note || decisionAnswered(row)) && (
          <p className="waitline">
            <b>{answeredByYou(s, row) ? 'Answered by you, not picked up' : decisionAnswered(row) && row.turn ? answeredWords(row.turn) : waitingOnAgentReply(row) ? `Waiting on an agent's reply${row.turn && turnReason(row.turn, turnTime(row.turn.since)) ? ` (${turnReason(row.turn, turnTime(row.turn.since))})` : ''}` : `Waiting on ${row.waiting_on === 'owner' ? 'you' : row.waiting_on === 'machine' ? 'a quiet machine' : row.waiting_on || 'something'}`}{row.waiting_note ? ':' : ''}</b> {row.waiting_note && <Linkify text={row.waiting_note} />}
          </p>
        )}
        <FactsBlock w={row} s={s} />
        {!ro && (
          <p className="meta">
            <AddToItem recordId={row.id} />
          </p>
        )}
        <p className="meta">
          <span>
            Agent{' '}
            <b>
              {row.agent || 'none yet'}
              {row.model ? ` · ${row.model}` : ''}
            </b>
          </span>
          <span>
            Branch <b className="mono">{row.branch || 'none yet'}</b>
          </span>
          <span>
            Worktree <b className="mono">{row.worktree || 'none yet'}</b>
          </span>
        </p>
      </div>
      {loadError && (
        <p className="muted" role="status">
          The text of this item could not be read: {loadError}
        </p>
      )}
      {loading && !rec && (
        <p className="muted" role="status">
          Reading the text of this item...
        </p>
      )}
      <div className="dgrid c2">
        <div className="colx">
          <section className="sec" id="d-checks">
            {notRun.length > 0 ? (
              <div className="notrun">
                <h3 id="h-nr">
                  <Glyph k="not-run" /> Not run ({notRun.length})
                </h3>
                <ul>
                  {notRun.map((c, i) => (
                    <li key={i}>
                      <Glyph k="not-run" />
                      <span>
                        {c.name}
                        <span className="why">
                          <Linkify text={c.note || 'No reason written'} />
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <Empty>{row.checks.length ? 'Nothing was left unrun.' : stageNo(row.stage) >= 4 ? 'No checks recorded yet.' : 'No checks are expected before the build starts.'}</Empty>
            )}
          </section>
          <Section id="d-ran" title="Checks that ran" n={ran.length}>
            {ran.length ? (
              <ul className="checks">
                {ran.map((c: Check, i) => (
                  <li key={i} className={c.result}>
                    <span>
                      <StatusChip k={c.result === 'pass' ? 'pass' : 'fail'} />
                    </span>
                    <span className="nm">
                      {c.name}
                      {c.note && (
                        <span className="nt">
                          <Linkify text={c.note} />
                        </span>
                      )}
                      <span className="nt proof">{c.proof ? `proved by run ${c.proof.run} at ${c.proof.commit.slice(0, 8)}` : 'claimed, not proved'}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>None have run.</Empty>
            )}
          </Section>
        </div>
        <div className="colx">
          <Section id="d-dev" title="Deviations for you">
            {dev ? (
              <div className="dev">
                <Md text={dev} flat />
              </div>
            ) : (
              <Empty>None recorded. The agent did what the brief said.</Empty>
            )}
          </Section>
          <Section id="d-rev" title="Reviews" n={row.reviews.length}>
            {row.reviews.length ? (
              <ul>
                {row.reviews.map((r, i) => (
                  <li key={i} className="rv">
                    <span className="chip">{r.kind}</span>
                    <span>
                      <Linkify text={r.verdict} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No review recorded yet.</Empty>
            )}
          </Section>
          {(next || row.next) && (
            <Section id="d-next" title="Next step">
              <Md text={next || row.next} flat />
            </Section>
          )}
          <section className="sec" id="d-brief" aria-label="Brief and plan">
            <details className="disc" open={!!briefText}>
              <summary>
                <TW />
                Brief {!briefText && <span className="muted nb">none written</span>}
              </summary>
              {briefText && (
                <div className="in">
                  <Md text={briefText} flat />
                </div>
              )}
            </details>
            <details className="disc">
              <summary>
                <TW />
                Plan {!planText && <span className="muted nb">none written</span>}
              </summary>
              {planText && (
                <div className="in">
                  <Md text={planText} flat />
                </div>
              )}
            </details>
            <details className="disc">
              <summary>
                <TW />
                Log and reports {!logText && <span className="muted nb">none yet</span>}
              </summary>
              {logText && (
                <div className="in">
                  <Md text={logText} flat />
                </div>
              )}
            </details>
          </section>
          {bugs.length > 0 && (
            <Section id="d-bugs" title="Bugs found here" n={bugs.length}>
              <ul>
                {bugs.map((b) => (
                  <li key={b.id} className="bugrow">
                    {b.row ? <SevChip sev={b.row.owner?.severity ?? b.row.severity} /> : <span className="muted">not found</span>}
                    <CardThumb pic={b.row?.thumbnail ?? null} />
                    <a href={hashOf('bugs', b.id)}>{b.row?.title ?? b.id}</a>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <FeaturesLine id={row.id} />
          <ResearchSection id={row.id} kind="work item" name={row.title} />
          <div id="d-ev" className="sec">
            <Attachments hostId={row.id} hostLabel={row.title.length > 40 ? `${row.title.slice(0, 38)}…` : row.title} list={atts} idp="wk" keys hrefFor={(e) => withQuery(route, { large: e.id })} intro={<>Pictures, recordings and reports for this work item.</>} />
          </div>
          <CommentsBlock id={row.id} kind="work" name={row.title} sectionId="d-cm" anchor="d-cm-h" fallback={comments.map((c) => ({ id: '', at: c.at, by: c.by, text: c.text }))} readonly={row.archived === true} box={!phone || row.archived === true} boxLink={ro ? <AskLine id={row.id} /> : null} />
        </div>
      </div>
    </div>
  );
}

export function Thumb({ e }: { e: Evidence }) {
  const [broken, setBroken] = useState(false);
  const ok = fileAvailable(e.file) && !broken;
  return (
    <a className="th" href={hashOf('evidence', e.id)}>
      <span className="im">
        {e.kind === 'picture' && ok ? <img src={fileUrl(e.file)} alt="" loading="lazy" onError={() => setBroken(true)} /> : <span className="lab">{ok ? e.kind : 'file not on disk'}</span>}
      </span>
      <span className="nm">{e.title || e.file}</span>
    </a>
  );
}

export function Work() {
  const { state: s } = useStore();
  const route = useRoute();
  const [pill, setPill] = useState<string>(route.q['release'] ?? '');
  const [notRun, setNotRun] = useState(false);
  const rows = useMemo(() => {
    if (!s) return [];
    return s.work.filter((w) => !w.archived && (!pill || w.release === pill) && (!notRun || checkCounts(w).notRun + checkCounts(w).fail > 0));
  }, [s, pill, notRun]);
  const groups = useMemo(() => (s ? workGroups(s, rows) : []), [s, rows]);
  const flat = useMemo(() => groups.flatMap((g) => g.rows.map((r) => r.id)), [groups]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape' && route.id) go('work');
      if (e.key === 'j' || e.key === 'k') {
        const at = flat.indexOf(route.id);
        const n = flat[at < 0 ? 0 : at + (e.key === 'j' ? 1 : -1)];
        if (n) goReplace('work', n);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [flat, route.id]);

  if (!s) return null;
  const rels = s.releases.filter((r) => s.work.some((w) => w.release === r.id));
  const nr = s.work.filter((w) => checkCounts(w).notRun + checkCounts(w).fail > 0).length;
  const reading = !!route.id;
  return (
    <div className={`bb${reading ? ' reading' : ''}`}>
      <div className="bb-list">
        <div className="bb-tools">
          <h1 className="h1 ls-h">Work in flight</h1>
          <button className="pill" type="button" aria-pressed={pill === '' && !notRun} onClick={() => (setPill(''), setNotRun(false))}>
            All <b>{s.work.length}</b>
          </button>
          {rels.map((r) => (
            <button key={r.id} className="pill" type="button" aria-pressed={pill === r.id} onClick={() => setPill(pill === r.id ? '' : r.id)}>
              {r.id} <b>{s.work.filter((w) => w.release === r.id).length}</b>
            </button>
          ))}
          <button className="pill" type="button" aria-pressed={notRun} onClick={() => setNotRun(!notRun)}>
            Not run or failed <b>{nr}</b>
          </button>
        </div>
        <TagNotices tags={s.release_tags ?? []} />
        <details className="legend">
          <summary>
            <TW />
            What the stage dots mean
          </summary>
          <p className="muted small-t">Each work item moves through eleven stages, left to right. A filled dot is a stage it has passed; the large one is where it is now.</p>
          <ol>
            {STAGES.map((st, i) => (
              <li key={st}>
                <span className="mono">{i + 1}</span> {stageWord(st)}
              </li>
            ))}
          </ol>
        </details>
        {s.work.length === 0 && (
          <div className="pad">
            <Empty>No work is recorded yet. A work item is one task an agent does. Agents add them with <span className="mono">dragsilk new work</span>, and they appear here.</Empty>
          </div>
        )}
        {s.work.length > 0 && rows.length === 0 && (
          <div className="pad">
            <Empty>No work item matches these filters.</Empty>
          </div>
        )}
        {(s.work.length > 0 ? groups : []).map((g) =>
          g.fold ? (
            <details key={g.key} className="bgrp bgrp-fold">
              <summary>
                <TW />
                {g.title} <span className="muted nb">{g.rows.length}, folded</span>
              </summary>
              <ul>
                {g.rows.map((w) => (
                  <WorkRowView key={w.id} w={w} s={s} current={w.id === route.id} />
                ))}
              </ul>
            </details>
          ) : (
            <section key={g.key} className={`bgrp ${g.you ? 'you' : ''}`} aria-label={g.title}>
              <h2>
                {g.you && <Glyph k="waiting" />}
                {g.title} <span className="n">{g.rows.length}</span>
              </h2>
              {g.rows.length === 0 ? (
                <p className="empty pad-s">Nothing waits on you.</p>
              ) : (
                <ul>
                  {g.rows.map((w) => (
                    <WorkRowView key={w.id} w={w} s={s} current={w.id === route.id} />
                  ))}
                </ul>
              )}
            </section>
          ),
        )}
        <ArchiveTail kind="work" parts={[{ n: s.work.filter((w) => w.archived).length, what: s.work.filter((w) => w.archived).length === 1 ? 'finished work item' : 'finished work items' }]} />
      </div>
      <div className="bb-detail" role="region" aria-label="Opened item">
        {route.id ? (
          <>
            <div className="bb-bar">
              <a className="btn quiet bb-back" href={hashOf('work')}>
                &#8592; Back to the list
              </a>
              <span className="muted bb-keys">
                <Kbd k="J" />
                <Kbd k="K" /> next or previous item · <Kbd k="Esc" /> close
              </span>
            </div>
            <Detail id={route.id} s={s} />
          </>
        ) : (
          <div className="pad">
            <Empty>Pick a work item on the left to see its checks, what was not run, and its text.</Empty>
          </div>
        )}
      </div>
    </div>
  );
}
