// Decisions: a question for the owner and its lettered options (Option nodes), the answer, the owner's note,
// editing with history, reopening. Wording and rules are those of the file store's edit.ts and `dragsilk ask`.
import { mutate, optText, ownerOnly, reqText, type App, type Caller, type Ctx, type Done, type Outcome, type Skipped } from './core.ts';
import { bad, refuse } from './errors.ts';
import { D_RE, OPTION_KEY_RE, resolveAs } from './ids.ts';
import { derivedWorkRelease } from './groups.ts';
import { inferProject, linkProject } from './projects.ts';
import { parseRecChanges, recChangeWords, type RecChange } from '../lib/decision-rec.ts';
import { takeSummary, type SummaryArgs } from './summary.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export interface OptionInput {
  key: string;
  text: string;
}

function checkOptions(options: OptionInput[]): OptionInput[] {
  const out = options.map((o) => ({ key: str(o.key).trim(), text: reqText(o.text, `the text of option "${str(o.key).slice(0, 40)}"`, 5000) }));
  for (const o of out) if (!OPTION_KEY_RE.test(o.key)) return bad(`option key "${o.key.slice(0, 40)}" must be letters, digits, dash or underscore (at most 40)`);
  if (new Set(out.map((o) => o.key)).size !== out.length) return bad('two options have the same key');
  if (out.length > 26) return bad('a decision has at most 26 options');
  return out;
}

async function nextDecisionId(tx: Tx): Promise<string> {
  const r = await tx.one(`MATCH (c:Counter {id: 'decision'}) SET c.value = c.value + 1 RETURN c.value AS v`);
  return `W${str(r?.['v'])}`;
}

async function createOptions(tx: Tx, decision: string, options: OptionInput[], from = 1): Promise<void> {
  if (options.length === 0) return;
  await tx.exec(
    `MATCH (d:Decision {id: $d})
     UNWIND $options AS o
     CREATE (n:Option:Record {id: $d + '/' + o.key, uid: 'option:' + $d + '/' + o.key, key: o.key, text: o.text, position: toInteger(o.position)})
     CREATE (n)-[:OF]->(d)`,
    { d: decision, options: options.map((o, i) => ({ ...o, position: from + i })) },
  );
}

export function ask(app: App, a: { title: string; options: OptionInput[]; recommendation?: string | null; about?: string[] | null; context?: string | null; project?: string | null; caller: Caller } & Pick<SummaryArgs, 'summary' | 'summaryExempt'>): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const title = reqText(a.title, 'title', 1000);
    const line = takeSummary(ctx, { summary: a.summary, summaryExempt: a.summaryExempt }, title, 'decision');
    const options = checkOptions(a.options ?? []);
    const rec = (a.recommendation ?? '').trim();
    if (rec && !options.some((o) => o.key === rec)) return bad(`--rec "${rec.slice(0, 40)}" is not one of the option keys: ${options.map((o) => o.key).join(', ') || 'none'}`);
    const about = [];
    for (const x of a.about ?? []) about.push(await resolveAs(tx, x, ['work', 'item', 'bug'], 'about'));
    const context = (optText(a.context, 'context', 50000) ?? '').trim();
    const id = await nextDecisionId(tx);
    await tx.exec(
      `CREATE (d:Decision:Record {id: $id, uid: $uid, title: $title, status: 'open', context: $context, created: datetime($now)}) SET d.summary = $summary, d.summarySource = $source`,
      { id, uid: `decision:${id}`, title, context, now: ctx.now, summary: line.summary, source: line.source },
    );
    await createOptions(tx, id, options);
    if (rec) await tx.exec(`MATCH (d:Decision {id: $id}), (o:Option {id: $oid}) CREATE (d)-[:RECOMMENDS]->(o)`, { id, oid: `${id}/${rec}` });
    for (const x of about) await tx.exec(`MATCH (d:Decision {id: $id}), (t:Record {uid: $uid}) CREATE (d)-[:ABOUT {validFrom: datetime($now), learnedAt: datetime($now)}]->(t)`, { id, uid: x.uid, now: ctx.now });
    const firstWork = about.find((x) => x.kind === 'work');
    let release: string | null = null;
    if (firstWork) {
      release = await derivedWorkRelease(tx, firstWork.id);
    }
    if (release) await tx.exec(`MATCH (d:Decision {id: $id}), (r:Release {id: $r}) CREATE (d)-[:CONCERNS]->(r)`, { id, r: release });
    await linkProject(tx, `decision:${id}`, await inferProject(tx, a.project, [...about.map((x) => x.uid), ...(release ? [`release:${release}`] : [])]));
    return {
      action: 'decision.ask',
      summary: `${id} asked: ${title}`,
      from: null,
      to: id,
      id,
      touched: [`decision:${id}`, ...about.map((x) => x.uid), ...(release ? [`release:${release}`] : [])],
    };
  });
}

interface DecisionRow {
  id: string;
  uid: string;
  title: string;
  status: string;
  context: string;
  answer: string;
  answerNote: string;
  answeredAt: string | null;
  history: string;
  recommendation: string;
  options: OptionInput[];
}

async function loadDecision(tx: Tx, idIn: string): Promise<DecisionRow> {
  const ref = await resolveAs(tx, idIn, ['decision'], 'id');
  const d = (await tx.one(
    `MATCH (d:Decision {id: $id}) OPTIONAL MATCH (d)-[:RECOMMENDS]->(r:Option)
     RETURN d.title AS title, d.status AS status, coalesce(d.context, '') AS context, coalesce(d.answer, '') AS answer, coalesce(d.answerNote, '') AS answerNote,
            d.answeredAt AS answeredAt, coalesce(d.history, '') AS history, coalesce(r.key, '') AS rec`,
    { id: ref.id },
  )) as Row;
  const opts = await tx.all(`MATCH (o:Option)-[:OF]->(:Decision {id: $id}) RETURN o.key AS key, o.text AS text ORDER BY o.position`, { id: ref.id });
  return {
    id: ref.id,
    uid: ref.uid,
    title: str(d['title']),
    status: str(d['status']),
    context: str(d['context']),
    answer: str(d['answer']),
    answerNote: str(d['answerNote']),
    answeredAt: d['answeredAt'] == null ? null : str(d['answeredAt']),
    history: str(d['history']),
    recommendation: str(d['rec']),
    options: opts.map((o) => ({ key: str(o['key']), text: str(o['text']) })),
  };
}

async function setAnswer(tx: Tx, ctx: Ctx, d: DecisionRow, answer: string, note: string): Promise<void> {
  await tx.exec(
    `MATCH (d:Decision {id: $id}) SET d.status = 'answered', d.answer = $answer, d.answerNote = $note, d.answeredAt = datetime($now)
     WITH d OPTIONAL MATCH (d)-[old:ANSWERED_WITH]->(:Option) DELETE old`,
    { id: d.id, answer, note, now: ctx.now },
  );
  if (answer) await tx.exec(`MATCH (d:Decision {id: $id}), (o:Option {id: $oid}) CREATE (d)-[:ANSWERED_WITH {at: datetime($now)}]->(o)`, { id: d.id, oid: `${d.id}/${answer}`, now: ctx.now });
}

function answerOp(accept: boolean) {
  return (app: App, a: { id: string; answer?: string | null; note?: string | null; caller: Caller }): Promise<Done> =>
    mutate(app, a.caller, async (tx, ctx) => {
      ownerOnly(ctx, 'answer a decision');
      const d = await loadDecision(tx, a.id);
      let answer: string;
      let note: string;
      if (accept) {
        if (!d.recommendation) return bad(`${d.id} has no recommendation to accept`);
        answer = d.recommendation;
        note = (optText(a.note, 'note', 5000) ?? '').trim() || 'accepted the recommendation';
      } else {
        answer = (a.answer ?? '').trim();
        note = (optText(a.note, 'note', 5000) ?? '').trim();
        if (answer === '' && !note) return bad('a free answer needs a note');
        if (answer !== '' && !d.options.some((o) => o.key === answer)) return bad(`"${answer.slice(0, 40)}" is not an option of ${d.id} (options: ${d.options.map((o) => o.key).join(', ') || 'none'})`);
      }
      const was = d.status === 'answered' ? d.answer || '(free note)' : null;
      await setAnswer(tx, ctx, d, answer, note);
      return {
        action: accept ? 'decision.accept' : 'decision.answer',
        summary: `${ctx.by} answered ${d.id} "${d.title}": ${answer ? `option ${answer}` : 'a free answer'}${note ? `, "${note}"` : ''}`,
        from: was,
        to: answer || note,
        touched: [d.uid],
        undo: ctx.isOwner ? { t: 'decision', id: d.id, prev: { status: d.status, answer: d.answer, answerNote: d.answerNote, answeredAt: d.answeredAt } } : undefined,
      };
    });
}
export const answerDecision = answerOp(false);
export const acceptRecommendation = (app: App, a: { id: string; note?: string | null; caller: Caller }): Promise<Done> => answerOp(true)(app, a);

export async function undoDecision(tx: Tx, ctx: Ctx, u: { id: string; prev: { status: string; answer: string; answerNote: string; answeredAt: string | null } }): Promise<string[]> {
  await tx.exec(
    `MATCH (d:Decision {id: $id}) SET d.status = $status, d.answer = $answer, d.answerNote = $note, d.answeredAt = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END
     WITH d OPTIONAL MATCH (d)-[old:ANSWERED_WITH]->(:Option) DELETE old`,
    { id: u.id, status: u.prev.status || 'open', answer: u.prev.answer, note: u.prev.answerNote, at: u.prev.answeredAt },
  );
  if (u.prev.status === 'answered' && u.prev.answer) {
    await tx.exec(`MATCH (d:Decision {id: $id}), (o:Option {id: $oid}) CREATE (d)-[:ANSWERED_WITH {at: datetime($now)}]->(o)`, { id: u.id, oid: `${u.id}/${u.prev.answer}`, now: ctx.now });
  }
  return [`decision:${u.id}`];
}

/** The most characters of one old or new text in the comment an edit leaves on a decision. */
const REWORD_CUT = 160;
/** The most changed parts the comment lists: the rest is counted. */
const REWORD_PARTS = 8;
const clip = (t: string): string => {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > REWORD_CUT ? `${one.slice(0, REWORD_CUT)}... [cut: ${one.length - REWORD_CUT} more characters]` : one;
};

/** "<who> changed the words of W12: title was "A", now "B"; option b was "X", now "Y"; option c added: "Z"; option d removed; context was "C", now "D"." */
function rewordWords(by: string, d: DecisionRow, title: string, options: OptionInput[], context: string): string {
  const parts: string[] = [];
  if (title !== d.title) parts.push(`title was "${clip(d.title)}", now "${clip(title)}"`);
  for (const o of d.options) {
    const now = options.find((n) => n.key === o.key);
    if (!now) parts.push(`option ${o.key} removed (was "${clip(o.text)}")`);
    else if (now.text !== o.text) parts.push(`option ${o.key} was "${clip(o.text)}", now "${clip(now.text)}"`);
  }
  for (const n of options) if (!d.options.some((o) => o.key === n.key)) parts.push(`option ${n.key} added: "${clip(n.text)}"`);
  if (context !== d.context) parts.push(`context was "${clip(d.context) || '(none)'}", now "${clip(context) || '(none)'}"`);
  const shown = parts.slice(0, REWORD_PARTS);
  const more = parts.length > shown.length ? `; and ${parts.length - shown.length} more changes` : '';
  return `${by} changed the words of ${d.id}: ${shown.join('; ')}${more}. The earlier words are kept in the decision's history. What you read before may not be what is there now.`;
}

const stamp = (iso: string): string => iso.slice(0, 16).replace('T', ' ');

export function editDecision(
  app: App,
  a: { id: string; title?: string | null; options?: OptionInput[] | null; recommendation?: string | null; context?: string | null; reopen?: boolean | null; caller: Caller },
): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const d = await loadDecision(tx, a.id);
    const reopen = a.reopen === true;
    if (d.status === 'answered' && !reopen) return refuse(`${d.id} is already answered: edit it with reopen (the old answer is kept in its history)`);
    const fields: string[] = [];
    const was: string[] = [];
    const title = a.title == null ? d.title : reqText(a.title, 'title', 1000);
    if (title !== d.title) {
      fields.push('title');
      was.push(`title was: ${d.title}`);
    }
    const options = a.options == null ? d.options : checkOptions(a.options);
    const optionsChanged = JSON.stringify(options) !== JSON.stringify(d.options);
    if (optionsChanged) {
      fields.push('options');
      was.push(`options were: ${d.options.map((o) => `${o.key}=${o.text}`).join('; ') || 'none'}`);
    }
    // an agent changes the words under the owner's eyes: the recommended option's text is not the agent's to change (the owner read
    // "accept this" next to it), and every other change of the title or of an option says so in the decision's own thread
    const reworded = d.options.filter((o) => options.some((n) => n.key === o.key && n.text !== o.text)).map((o) => o.key);
    if (!ctx.isOwner && d.recommendation && reworded.includes(d.recommendation)) {
      return refuse(`the text of option ${d.recommendation} of ${d.id} is the recommended one and does not change under the owner's eyes: recommend another option first (dragsilk decision ${d.id} --rec <option> --why "<reason>"), or ask the owner`);
    }
    const rec = a.recommendation == null ? d.recommendation : a.recommendation.trim();
    if (rec && !options.some((o) => o.key === rec)) return bad(`recommendation "${rec.slice(0, 40)}" is not one of the option keys: ${options.map((o) => o.key).join(', ') || 'none'}`);
    // never silent: a recommendation moves only through recommendDecision (reason required, owner told)
    if (rec !== d.recommendation) return refuse(`change the recommendation on its own with --rec and --why: dragsilk decision ${d.id} --rec <option> --why "<reason>" (an edit of the words or options does not move it)`);
    const context = a.context == null ? d.context : (optText(a.context, 'context', 50000) ?? '').trim();
    if (context !== d.context) {
      fields.push('context');
      was.push(`context was: ${d.context || '(none)'}`);
    }
    if (reopen && d.status === 'answered') {
      fields.push('answer');
      was.push(`answer was: ${d.answer ? `option ${d.answer}` : 'a free answer'}${d.answerNote ? `, "${d.answerNote}"` : ''} (answered ${d.answeredAt ? stamp(d.answeredAt) : 'earlier'})`);
    }
    if (fields.length === 0) return refuse('nothing to change');
    const entry = `### ${stamp(ctx.now)} ${ctx.by}\n${was.length ? was.join('\n') : 'context changed'}`;
    await tx.exec(
      `MATCH (d:Decision {id: $id}) SET d.title = $title, d.context = $context, d.history = CASE WHEN $entry = '' THEN d.history WHEN d.history IS NULL OR d.history = '' THEN $entry ELSE d.history + '\n\n' + $entry END`,
      { id: d.id, title, context, entry },
    );
    if (optionsChanged) {
      const keep = new Set(options.map((o) => o.key));
      await tx.exec(`MATCH (o:Option)-[:OF]->(:Decision {id: $id}) WHERE NOT o.key IN $keep DETACH DELETE o`, { id: d.id, keep: [...keep] });
      for (const [i, o] of options.entries()) {
        const have = d.options.some((x) => x.key === o.key);
        if (have) await tx.exec(`MATCH (n:Option {id: $oid}) SET n.text = $text, n.position = toInteger($pos)`, { oid: `${d.id}/${o.key}`, text: o.text, pos: i + 1 });
        else await createOptions(tx, d.id, [o], i + 1);
      }
    }
    if (!ctx.isOwner && (title !== d.title || optionsChanged || context !== d.context)) {
      // the entry the owner gets, as recommendDecision leaves one: who changed what, the old words and the new, cut
      const words = rewordWords(ctx.by, d, title, options, context);
      await tx.exec(
        `MATCH (t:Decision {id: $id}) CREATE (c:Comment:Record {id: $cid, uid: $cuid, text: $text, at: datetime($now), by: $by, system: true}) CREATE (c)-[:COMMENT_ON]->(t)`,
        { id: d.id, cid: `CM-${ctx.n}`, cuid: `comment:CM-${ctx.n}`, text: words, now: ctx.now, by: ctx.by },
      );
    }
    if (optionsChanged || rec !== d.recommendation) {
      await tx.exec(`MATCH (:Decision {id: $id})-[r:RECOMMENDS]->(:Option) DELETE r`, { id: d.id });
      if (rec) await tx.exec(`MATCH (d:Decision {id: $id}), (o:Option {id: $oid}) CREATE (d)-[:RECOMMENDS]->(o)`, { id: d.id, oid: `${d.id}/${rec}` });
    }
    if (reopen && d.status === 'answered') {
      await tx.exec(
        `MATCH (d:Decision {id: $id}) SET d.status = 'open', d.answer = '', d.answerNote = '', d.answeredAt = null
         WITH d OPTIONAL MATCH (d)-[old:ANSWERED_WITH]->(:Option) DELETE old`,
        { id: d.id },
      );
    }
    return {
      action: 'decision.edit',
      summary: `${ctx.by} edited ${fields.join(', ')} of ${d.id} "${title}"${reopen && d.status === 'answered' ? ' and reopened it' : ''}`,
      from: was.join(' | ') || null,
      to: fields.join(', '),
      touched: [d.uid],
    };
  });
}

/** Change the recommended option of an OPEN decision. The old option, the day, who and the reason stay on the decision, and a comment tells the owner who reads it. */
export function recommendDecision(app: App, a: { id: string; option: string; why: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const d = await loadDecision(tx, a.id);
    if (d.status === 'answered') return refuse(`${d.id} is already answered: the recommendation of an answered decision does not change (the owner's answer stands; reopen it first if the question is open again)`);
    const option = str(a.option).trim();
    if (!d.options.some((o) => o.key === option)) return bad(`"${option.slice(0, 40)}" is not an option of ${d.id} (options: ${d.options.map((o) => o.key).join(', ') || 'none'})`);
    if (option === d.recommendation) return refuse(`${d.id} already recommends ${option}`);
    const why = reqText(a.why, '--why (the reason for the change)', 2000);
    const change: RecChange = { from: d.recommendation, to: option, at: ctx.now, by: ctx.by, why };
    const cur = await tx.one(`MATCH (d:Decision {id: $id}) RETURN d.recChanges AS log`, { id: d.id });
    const log = [...parseRecChanges(cur?.['log']), change];
    const words = recChangeWords(change);
    const entry = `### ${stamp(ctx.now)} ${ctx.by}\n${words.replace('Recommendation', 'recommendation')}`;
    await tx.exec(
      `MATCH (d:Decision {id: $id}) SET d.recChanges = $log, d.history = CASE WHEN d.history IS NULL OR d.history = '' THEN $entry ELSE d.history + '\n\n' + $entry END`,
      { id: d.id, log: JSON.stringify(log), entry },
    );
    await tx.exec(`MATCH (:Decision {id: $id})-[r:RECOMMENDS]->(:Option) DELETE r`, { id: d.id });
    await tx.exec(`MATCH (d:Decision {id: $id}), (o:Option {id: $oid}) CREATE (d)-[:RECOMMENDS]->(o)`, { id: d.id, oid: `${d.id}/${option}` });
    // the entry the owner gets: the decision he is reading says in its own thread that the recommendation moved, and why
    await tx.exec(
      `MATCH (t:Decision {id: $id}) CREATE (c:Comment:Record {id: $cid, uid: $cuid, text: $text, at: datetime($now), by: $by, system: true}) CREATE (c)-[:COMMENT_ON]->(t)`,
      { id: d.id, cid: `CM-${ctx.n}`, cuid: `comment:CM-${ctx.n}`, text: words, now: ctx.now, by: ctx.by },
    );
    return {
      action: 'decision.recommend',
      summary: `${ctx.by} changed the recommendation of ${d.id} from ${d.recommendation || 'none'} to ${option}: ${why}`,
      from: d.recommendation || null,
      to: option,
      touched: [d.uid],
    };
  });
}

export function logDecision(app: App, a: { id: string; d: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const dec = await resolveAs(tx, a.id, ['decision'], 'id');
    const d = (a.d ?? '').trim();
    if (!D_RE.test(d)) return bad(`"${d.slice(0, 20)}" is not a D-number (D672)`);
    const cur = await tx.one(`MATCH (x:Decision {id: $id}) RETURN x.d AS d`, { id: dec.id });
    if (cur?.['d'] === d) return { skipped: true, id: dec.id, message: `${dec.id} is already logged as ${d}` };
    // the D-number links a decision to the owner's decision log: an agent does not overwrite one that is set (it has no undo); the owner may
    if (!ctx.isOwner && typeof cur?.['d'] === 'string' && cur['d'] !== '') return refuse(`${dec.id} is already logged as ${cur['d']}: an existing D-number is not overwritten (only the owner changes it)`);
    await tx.exec(`MATCH (x:Decision {id: $id}) SET x.d = $d`, { id: dec.id, d });
    return { action: 'decision.log', summary: `${dec.id} logged as ${d}`, from: cur?.['d'] ?? null, to: d, touched: [dec.uid] };
  });
}
