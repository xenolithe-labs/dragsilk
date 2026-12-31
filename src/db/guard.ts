// The model guard (W176 C, rebuilt in the fix round of 28 Dec: M9). A statement that writes may only name labels, edge types and
// properties that src/model/model.ts declares, and may not write a map whose keys are not in the statement.
// It reads TOKENS, not text: a lexer takes strings, comments (with an apostrophe in them), back-ticked names and numbers apart
// first, then a small walk over the brackets finds the label, edge type and property positions of a pattern, so
//   - keywords are found in any case (`create`, `Merge`);
//   - a name in back-ticks is refused in a write (it could hide any name);
//   - a property is checked against the properties of ITS label (`Bug.summary` is refused), not against one flat list;
//   - `SET n = $m`, `SET n += $m`, `SET n[$k] = 1` and `SET n:$(label)` are refused (a typed helper in src/db/write.ts writes a
//     dynamic map, after it checked its keys); a map LITERAL in a SET has its keys checked;
//   - `apoc.*`, `LOAD CSV` and any procedure outside `db.*` are refused in every statement.
// A map literal that is only data (`WITH {foo: 1} AS m`) is not a name the model must know. `dragsilk doctor` still scans what the
// database really holds (model-unknown) as the backstop.
import { ALL_EDGE_TYPES, ALL_LABELS, ALL_PROPS, EDGES, NODES } from '../model/model.ts';

type Tok = { t: 'id' | 'bt' | 'str' | 'num' | 'param' | 'dyn' | 'p'; v: string };

/** The tokens of a statement. Comments are dropped. Throws a plain Error on an unterminated string, comment or back-tick. */
export function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error('an unterminated comment');
      i = end + 2;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      if (j >= n) throw new Error('an unterminated string');
      out.push({ t: 'str', v: src.slice(i + 1, j) });
      i = j + 1;
    } else if (c === '`') {
      let j = i + 1;
      for (;;) {
        if (j >= n) throw new Error('an unterminated back-ticked name');
        if (src[j] === '`') {
          if (src[j + 1] === '`') j += 2;
          else break;
        } else j++;
      }
      out.push({ t: 'bt', v: src.slice(i + 1, j) });
      i = j + 1;
    } else if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i))!;
      out.push({ t: 'num', v: m[0] });
      i += m[0].length;
    } else if (c === '$') {
      if (src[i + 1] === '(') {
        out.push({ t: 'dyn', v: '$(' });
        i += 2;
      } else {
        const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|`[^`]*`)/.exec(src.slice(i));
        if (!m) throw new Error('a "$" that is not a parameter');
        out.push({ t: 'param', v: m[0] });
        i += m[0].length;
      }
    } else if (/[\p{L}_]/u.test(c)) {
      const m = /^[\p{L}\p{N}_]+/u.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
    } else {
      const two = src.slice(i, i + 2);
      if (['+=', '<>', '<=', '>=', '=~', '..', '->', '<-'].includes(two)) {
        out.push({ t: 'p', v: two });
        i += 2;
      } else {
        out.push({ t: 'p', v: c });
        i++;
      }
    }
  }
  return out;
}

const up = (t: Tok | undefined): string => (t && t.t === 'id' ? t.v.toUpperCase() : '');
const isP = (t: Tok | undefined, v: string): boolean => t !== undefined && t.t === 'p' && t.v === v;
const WRITE_WORDS = new Set(['CREATE', 'MERGE', 'SET', 'DELETE', 'REMOVE', 'FOREACH']);
const DDL_START = new Set(['CONSTRAINT', 'INDEX', 'RANGE', 'TEXT', 'POINT', 'LOOKUP', 'FULLTEXT', 'VECTOR']);
const CLAUSE = new Set(['MATCH', 'OPTIONAL', 'WITH', 'RETURN', 'CREATE', 'MERGE', 'DELETE', 'DETACH', 'REMOVE', 'UNWIND', 'CALL', 'WHERE', 'FOREACH', 'ORDER', 'SKIP', 'LIMIT', 'UNION', 'SET', 'ON', 'USING', 'LOAD', 'YIELD']);
const SUBQUERY_WORDS = new Set(['CALL', 'EXISTS', 'COUNT', 'COLLECT']);

interface Frame {
  open: '(' | '[' | '{' | 'sub';
  head: boolean;
  v: string | null;
  labels: string[];
  /** The bracket follows CALL: its variable list, not a pattern. */
  afterCall: boolean;
  /** A `{` that is the property map of the pattern of the enclosing frame. */
  owner: Frame | null;
  /** How many head tokens were read (the variable name is the first). */
  n: number;
}

/** The node types whose labels contain all of these (an empty list matches none). */
function typesWith(labels: string[]): string[] {
  if (labels.length === 0) return [];
  return Object.entries(NODES)
    .filter(([, spec]) => labels.every((l) => spec.labels.includes(l)))
    .map(([name]) => name);
}

/** The properties a variable with these labels (or an edge with these types) may carry; null when nothing is known about it. */
function allowedFor(labels: string[], types: string[]): Set<string> | null {
  if (types.length > 0) {
    const ok = types.filter((t) => t in EDGES);
    return ok.length > 0 ? new Set(ok.flatMap((t) => EDGES[t]!.props)) : null;
  }
  const ts = typesWith(labels);
  return ts.length > 0 ? new Set(ts.flatMap((t) => NODES[t]!.props)) : null;
}

/** What a statement names that the model does not know, and what it writes that cannot be checked (empty = fine). */
export function modelProblems(cypher: string): string[] {
  let toks: Tok[];
  try {
    toks = lex(cypher);
  } catch (e) {
    return [`the statement cannot be read (${(e as Error).message})`];
  }
  const out: string[] = [];
  const add = (p: string): void => void out.push(p);

  // refused in every statement
  for (const [i, t] of toks.entries()) {
    if (t.t === 'id' && t.v.toLowerCase() === 'apoc') add('apoc procedures and functions are refused');
    if (up(t) === 'LOAD' && up(toks[i + 1]) === 'CSV') add('LOAD CSV is refused');
    if (t.t === 'dyn') add('a dynamic label, type or property name ($(…)) is refused');
    if (up(t) === 'CALL' && toks[i + 1]?.t === 'id' && isP(toks[i + 2], '.')) {
      const ns = toks[i + 1]!.v.toLowerCase();
      const name = toks[i + 3]?.v.toLowerCase();
      if (ns !== 'db' && !(ns === 'dbms' && name === 'components')) add(`the procedure ${toks[i + 1]!.v}.… is refused (only db.* and dbms.components are read)`);
    }
  }
  // data definition (constraints and indexes) is applied by src/db/setup.ts from db/constraints.cypher, not through a transaction
  if (['CREATE', 'DROP', 'SHOW'].includes(up(toks[0])) && (up(toks[0]) !== 'CREATE' || DDL_START.has(up(toks[1])) || (up(toks[1]) === 'OR' && up(toks[2]) === 'REPLACE'))) return [...new Set(out)];
  const writes = toks.some((t) => WRITE_WORDS.has(up(t)));
  if (!writes) return [...new Set(out)];
  if (toks.some((t) => t.t === 'bt')) add('a back-ticked name is refused in a statement that writes');

  // pass 1: brackets. Labels, edge types, the property maps of patterns, and which variable has which labels
  const varLabels = new Map<string, string[]>();
  const varTypes = new Map<string, string[]>();
  const stack: Frame[] = [];
  const top = (): Frame | undefined => stack[stack.length - 1];
  const checkLabel = (l: string): void => {
    if (!ALL_LABELS.has(l)) add(`label ${l}`);
  };
  const checkKey = (key: string, labels: string[], types: string[]): void => {
    const known = allowedFor(labels, types);
    if (known) {
      if (!known.has(key)) add(ALL_PROPS.has(key) ? `property ${key} of ${types.length > 0 ? types.join('|') : labels.filter((l) => l !== 'Record').join(':') || labels.join(':')}` : `property ${key}`);
    } else if (!ALL_PROPS.has(key)) add(`property ${key}`);
  };
  let lastClosedCall = false;
  let i = 0;
  while (i < toks.length) {
    const t = toks[i]!;
    const f = top();
    if (t.t === 'p' && (t.v === '(' || t.v === '[' || t.v === '{')) {
      const prev = toks[i - 1];
      if (t.v === '{') {
        const subquery = (prev !== undefined && SUBQUERY_WORDS.has(up(prev))) || lastClosedCall;
        // the property map of a pattern: after the variable or labels of a node or edge pattern (`[{…}]` is a list of maps, not a pattern)
        const owner = !subquery && f && (f.open === '(' || f.open === '[') && f.head && (f.open === '(' || f.n > 0 || f.labels.length > 0) ? f : null;
        stack.push({ open: subquery ? 'sub' : '{', head: false, v: null, labels: [], afterCall: false, owner, n: 0 });
      } else stack.push({ open: t.v, head: true, v: null, labels: [], afterCall: up(prev) === 'CALL', owner: null, n: 0 });
      lastClosedCall = false;
      i++;
      continue;
    }
    if (t.t === 'p' && (t.v === ')' || t.v === ']' || t.v === '}')) {
      const closed = stack.pop();
      lastClosedCall = closed !== undefined && closed.open === '(' && closed.afterCall;
      if (closed && closed.v !== null && closed.labels.length > 0) {
        if (closed.open === '(' && !varLabels.has(closed.v)) varLabels.set(closed.v, closed.labels);
        if (closed.open === '[' && !varTypes.has(closed.v)) varTypes.set(closed.v, closed.labels);
      }
      i++;
      continue;
    }
    lastClosedCall = false;
    if (f && (f.open === '(' || f.open === '[') && f.head && t.t === 'id' && f.n === 0) {
      f.v = t.v;
      f.n++;
      i++;
      continue;
    }
    if (!isP(t, ':')) {
      if (f && f.head) f.head = false;
      i++;
      continue;
    }
    // a colon
    if (f && f.open === '{') {
      // a map key: the token before the colon (checked only in the property map of a pattern)
      const key = toks[i - 1];
      if (key && key.t === 'id' && f.owner) {
        if (f.owner.open === '(') checkKey(key.v, f.owner.labels, []);
        else checkKey(key.v, [], f.owner.labels);
      }
      i++;
      continue;
    }
    // a label or edge type chain: :A:B  :A|B  :A&B  :!A
    const isType = f?.open === '[';
    const names: string[] = [];
    let j = i;
    while (isP(toks[j], ':') || isP(toks[j], '|') || isP(toks[j], '&')) {
      let k = j + 1;
      if (isP(toks[k], ':') || isP(toks[k], '!')) k++;
      if (toks[k]?.t !== 'id') break;
      names.push(toks[k]!.v);
      j = k + 1;
    }
    if (names.length === 0) {
      i++;
      continue;
    }
    for (const nm of names) {
      if (isType) {
        if (!ALL_EDGE_TYPES.has(nm)) add(`edge type ${nm}`);
      } else checkLabel(nm);
    }
    if (f && (f.open === '(' || f.open === '[') && f.head) f.labels.push(...names);
    else if (!isType) {
      // `n:Item` in a WHERE, `SET n:Label`, `REMOVE n:Label`: the variable has these labels
      const v = toks[i - 1];
      if (v?.t === 'id' && !varLabels.has(v.v)) varLabels.set(v.v, names);
    }
    i = j;
  }

  // pass 2: SET and REMOVE items
  const depthEnd = (from: number): number => {
    let d = 0;
    let j = from;
    for (; j < toks.length; j++) {
      const x = toks[j]!;
      if (x.t === 'p' && '([{'.includes(x.v)) d++;
      else if (x.t === 'p' && ')]}'.includes(x.v)) {
        if (d === 0) return j;
        d--;
      } else if (d === 0 && x.t === 'id' && CLAUSE.has(up(x))) return j;
    }
    return j;
  };
  const propOf = (v: string): { labels: string[]; types: string[] } => ({ labels: varLabels.get(v) ?? [], types: varTypes.get(v) ?? [] });
  for (let s = 0; s < toks.length; s++) {
    const w = up(toks[s]);
    if (w !== 'SET' && w !== 'REMOVE') continue;
    const end = depthEnd(s + 1);
    let p = s + 1;
    while (p < end) {
      // one item, up to the next comma at depth 0
      let q = p;
      let d = 0;
      for (; q < end; q++) {
        const x = toks[q]!;
        if (x.t === 'p' && '([{'.includes(x.v)) d++;
        else if (x.t === 'p' && ')]}'.includes(x.v)) d--;
        else if (d === 0 && isP(x, ',')) break;
      }
      const a = toks[p];
      const b = toks[p + 1];
      if (a?.t === 'id') {
        if (isP(b, '.') && toks[p + 2]?.t === 'id') {
          const { labels, types } = propOf(a.v);
          checkKey(toks[p + 2]!.v, labels, types);
          if (w === 'SET' && !(isP(toks[p + 3], '=') || isP(toks[p + 3], '+='))) {
            /* `SET n.x` alone is not valid Cypher; nothing more to read */
          }
        } else if (w === 'SET' && (isP(b, '=') || isP(b, '+='))) {
          if (isP(toks[p + 2], '{')) {
            // a map literal: its keys are in the statement
            const { labels, types } = propOf(a.v);
            let dd = 0;
            for (let r = p + 2; r < q; r++) {
              const x = toks[r]!;
              if (x.t === 'p' && '([{'.includes(x.v)) dd++;
              else if (x.t === 'p' && ')]}'.includes(x.v)) dd--;
              else if (dd === 1 && x.t === 'id' && isP(toks[r + 1], ':') && (isP(toks[r - 1], '{') || isP(toks[r - 1], ','))) checkKey(x.v, labels, types);
            }
          } else add(`a dynamic map is written (SET ${a.v} ${b!.v} …): use a typed helper from src/db/write.ts, which checks its keys against the model`);
        } else if (isP(b, '[')) add(`a dynamic property name (${a.v}[…]) is written`);
      }
      p = q + 1;
    }
  }
  return [...new Set(out)];
}

/** A statement that must not write (the raw readers): refused when it holds a write word, apoc or LOAD CSV. */
export function assertReadOnly(cypher: string): void {
  assertDeclared(cypher);
  if (lex(cypher).some((t) => WRITE_WORDS.has(up(t)))) throw new ModelViolation(['a write in a read-only statement'], cypher);
}

export class ModelViolation extends Error {
  constructor(problems: string[], cypher: string) {
    super(`the data model does not declare ${problems.join(', ')} (src/model/model.ts). Statement: ${cypher.replace(/\s+/g, ' ').slice(0, 160)}`);
    this.name = 'ModelViolation';
  }
}

export function assertDeclared(cypher: string): void {
  const p = modelProblems(cypher);
  if (p.length > 0) throw new ModelViolation(p, cypher);
}
