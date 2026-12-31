// A decision's recommendation changes in the open (item I-132): every change is kept on the decision (`Decision.recChanges`, a JSON list, oldest
// first) and read by the page, `dragsilk show` and the comment the owner gets, all with the same words. Pure: no database.

export interface RecChange {
  /** The option that was recommended before ('' when there was none). */
  from: string;
  to: string;
  /** ISO time of the change. */
  at: string;
  by: string;
  why: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The list as stored; a value that does not read is an empty list (nothing is guessed). */
export function parseRecChanges(text: unknown): RecChange[] {
  if (typeof text !== 'string' || text === '') return [];
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v)) return [];
    const out: RecChange[] = [];
    for (const x of v) {
      if (x === null || typeof x !== 'object') return [];
      const o = x as Record<string, unknown>;
      if (typeof o['from'] !== 'string' || typeof o['to'] !== 'string' || typeof o['at'] !== 'string' || typeof o['by'] !== 'string' || typeof o['why'] !== 'string') return [];
      out.push({ from: o['from'], to: o['to'], at: o['at'], by: o['by'], why: o['why'] });
    }
    return out;
  } catch {
    return [];
  }
}

/** "Recommendation changed from a to b on 29 Dec: <reason>" ("set to b" when there was none). The day is the UTC day, as every other date word here. */
export function recChangeWords(c: RecChange): string {
  const d = new Date(c.at);
  const day = Number.isNaN(d.getTime()) ? 'a date not known' : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return `${c.from === '' ? `Recommendation set to ${c.to}` : `Recommendation changed from ${c.from} to ${c.to}`} on ${day}: ${c.why}`;
}
