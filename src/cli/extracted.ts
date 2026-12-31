// `dragsilk extracted add|list|confirm|dismiss` (I-133, D723): an agent writes the facts its model extracted from text; the tracker
// stores, marks and shows them. This command calls no model and makes no network call but the tracker's own GraphQL API.
import { parseArgs } from 'node:util';
import { TrackError, Usage, type Tracker } from './tracker.ts';

export const EXTRACTED_USAGE = `  extracted add <subject id> --statement "..." --source <record id> (--quote "..." | --lines 12-18) --model <model> [--object <record id>]
                 a fact your model extracted from the text of the source (a comment CM-12, a decision, an item, research...); prints X-001.
                 Marked "extracted", shown on the record's page under "Extracted (not typed)", counted in nothing typed
  extracted list [--about <id>] [--state extracted|confirmed|dismissed|all] [--json]   (default: all but the dismissed)
  extracted confirm <X-id> [--note "..."]   the owner only (on the page); an agent is refused
  extracted dismiss <X-id> [--note "..."]   the owner, or the agent that wrote the fact`;

interface Ref {
  id: string;
  kind: string;
}
interface Row {
  id: string;
  label: string;
  statement: string;
  subject: Ref;
  object: Ref | null;
  source: Ref;
  quote: string | null;
  lines: string | null;
  quoteSeen: boolean | null;
  by: string;
  model: string;
  at: string;
  state: string;
  stateBy: string | null;
  withheld: string | null;
}

const SELECTION = 'id label statement subject { id kind } object { id kind } source { id kind } quote lines quoteSeen by model at state stateBy stateAt stateNote withheld';
const say = (s: string): void => void process.stdout.write(`${s}\n`);

function opts(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: { statement: { type: 'string' }, source: { type: 'string' }, quote: { type: 'string' }, lines: { type: 'string' }, model: { type: 'string' }, object: { type: 'string' }, about: { type: 'string' }, state: { type: 'string' }, note: { type: 'string' }, json: { type: 'boolean' } },
    });
  } catch (e) {
    throw new Usage((e as Error).message);
  }
}

const need = (v: string | undefined, what: string): string => {
  if (v === undefined || v.trim() === '') throw new Usage(`extracted: missing ${what}`);
  return v;
};

/** The lines `dragsilk extracted list` prints: every row says "extracted", whatever its state. */
export function listLines(rows: Row[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const where = [r.source.id, r.lines ? `lines ${r.lines}` : null].filter(Boolean).join(' ');
    out.push(`${r.id}  extracted${r.state === 'extracted' ? '' : `, ${r.state}`}  ${r.subject.id}${r.object ? ` -> ${r.object.id}` : ''}  ${r.statement}`);
    out.push(`    from ${where}${r.quote ? `: "${r.quote.length > 160 ? `${r.quote.slice(0, 160)}...` : r.quote}"` : ''}${r.quoteSeen === false ? ' (quote not found in the source)' : ''}  by ${r.by} with ${r.model}, ${r.at.slice(0, 10)}`);
  }
  out.push(`${rows.length} extracted ${rows.length === 1 ? 'fact' : 'facts'} (not typed: counted in no list, check or release)`);
  return out;
}

export async function cmdExtracted(T: Tracker, argv: string[]): Promise<void> {
  const { values, positionals } = opts(argv);
  const sub = need(positionals[0], 'add, list, confirm or dismiss');
  switch (sub) {
    case 'add': {
      if (positionals.length !== 2) throw new Usage('extracted add takes one subject id: dragsilk extracted add <subject id> --statement "..." --source <id> --quote "..." --model <model>');
      const subject = positionals[1]!;
      const statement = need(values.statement, '--statement');
      const source = need(values.source, '--source');
      const model = need(values.model, '--model');
      if (values.quote === undefined && values.lines === undefined) throw new Usage('extracted add: say where in the source the fact was read: --quote "..." or --lines 12-18 (or both)');
      const variables: Record<string, unknown> = { subject, statement, source, model };
      if (values.object !== undefined) variables['object'] = values.object;
      if (values.quote !== undefined) variables['quote'] = values.quote;
      if (values.lines !== undefined) variables['lines'] = values.lines;
      const r = await T.write({ command: `extracted add ${subject.slice(0, 40)}`, mutation: 'addExtractedFact', variables, by: null });
      if (!r.queued) say(r.done.id ? `${r.done.id}${r.done.change ? '' : ` (${r.done.message ?? 'already there'})`}` : (r.done.message ?? 'added'));
      return;
    }
    case 'list': {
      if (positionals.length > 1) throw new Usage(`extracted list takes only options, not "${positionals[1]!.slice(0, 40)}"`);
      const d = await T.read<{ extractedFacts: Row[] }>(`query($about: ID, $state: String) { extractedFacts(about: $about, state: $state) { ${SELECTION} } }`, { about: values.about ?? null, state: values.state ?? null });
      if (values.json) return void process.stdout.write(`${JSON.stringify(d.extractedFacts, null, 2)}\n`);
      for (const l of listLines(d.extractedFacts)) say(l);
      return;
    }
    case 'confirm':
    case 'dismiss': {
      if (positionals.length !== 2) throw new Usage(`extracted ${sub} takes one fact id (X-001)`);
      const id = positionals[1]!;
      if (!/^X-\d{3,}$/.test(id)) throw new TrackError(`"${id.slice(0, 40)}" is not an extracted fact (X-001)`);
      const mutation = sub === 'confirm' ? 'confirmExtractedFact' : 'dismissExtractedFact';
      const r = await T.write({ command: `extracted ${sub} ${id}`, mutation, variables: { id, ...(values.note !== undefined ? { note: values.note } : {}) }, by: null });
      if (!r.queued) say(r.done.message ?? `${id}: ${sub === 'confirm' ? 'confirmed' : 'dismissed'}`);
      return;
    }
    default:
      throw new Usage(`unknown extracted command "${sub.slice(0, 40)}" (add, list, confirm, dismiss)`);
  }
}
