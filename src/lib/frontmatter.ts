// Reading the old file store (the records of the first version): front matter and `##` sections. Read only: the tracker
// writes no record files any more (everything is in the graph), so there is no writer here.
import { isMap, parseDocument as parseYaml, type SchemaOptions } from 'yaml';
import { readFileSync } from 'node:fs';

export type Fm = Record<string, unknown>;

export interface Parsed {
  fm: Fm;
  body: string;
}

export class TrackerError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'TrackerError';
    this.status = status;
  }
}

// Numbers are not a type here: `release: 1.10`, `0123` and a 20 digit id are the text they are written as, so a read
// cannot turn them into 1.1, 123 or 12345678901234567000. Booleans and null keep their YAML meaning.
const NUMBER_TAGS = new Set(['tag:yaml.org,2002:int', 'tag:yaml.org,2002:float']);
const YAML_OPTIONS: SchemaOptions = {
  customTags: (tags) => tags.filter((t) => typeof t === 'string' || !NUMBER_TAGS.has(t.tag)),
};

// The YAML package checks duplicate keys in O(n^2) and parses synchronously: 40,000 `kN: v` lines stop the whole process for 25 s
// (security review S1). A real block is a few dozen lines, so a longer one is refused before the parser sees it.
export const MAX_FRONT_MATTER_BYTES = 16 * 1024;
export const MAX_FRONT_MATTER_LINES = 500;

/** Split `---` YAML `---` and the markdown body. The first closing `---` line ends the block; later `---` lines belong to the body. */
export function parseDocument(text: string): Parsed {
  const t = text.replace(/\r\n/g, '\n');
  if (!t.startsWith('---\n')) throw new TrackerError('no front matter: the file must start with a --- line');
  const rest = t.slice(4);
  let end = -1;
  let bodyStart = -1;
  if (rest.startsWith('---\n') || rest === '---') {
    end = 0;
    bodyStart = rest.startsWith('---\n') ? 4 : 3;
  } else {
    const at = rest.indexOf('\n---\n');
    if (at >= 0) {
      end = at + 1;
      bodyStart = at + 5;
    } else if (rest.endsWith('\n---')) {
      end = rest.length - 3;
      bodyStart = rest.length;
    }
  }
  if (end < 0) throw new TrackerError('front matter is not closed: no second --- line');
  const yamlText = rest.slice(0, end);
  if (yamlText.length > MAX_FRONT_MATTER_BYTES || lineCount(yamlText) > MAX_FRONT_MATTER_LINES) {
    throw new TrackerError(`front matter is longer than ${MAX_FRONT_MATTER_BYTES / 1024} KB or ${MAX_FRONT_MATTER_LINES} lines: not read`, 422);
  }
  const doc = parseYaml(yamlText, YAML_OPTIONS);
  if (doc.errors.length > 0) throw new TrackerError(`front matter is not valid YAML: ${doc.errors[0]!.message.split('\n')[0]}`);
  if (doc.contents !== null && !isMap(doc.contents)) throw new TrackerError('front matter must be a YAML mapping');
  const data = (doc.toJS() ?? {}) as Fm;
  let body = rest.slice(bodyStart);
  // one blank line separates the block and the body
  if (body.startsWith('\n')) body = body.slice(1);
  return { fm: data, body };
}

function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

export function readDocument(path: string): Parsed {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new TrackerError(`cannot read ${path}: ${(e as Error).message}`, 404);
  }
  try {
    return parseDocument(text);
  } catch (e) {
    if (e instanceof TrackerError) throw new TrackerError(`${path}: ${e.message}`, 422);
    throw e;
  }
}

// ---- sections ----

export interface Section {
  name: string;
  /** The text under the heading, outer blank lines removed. */
  text: string;
  /** Offsets into the body: the heading line starts at `start`; the section ends at `end` (the next heading or the end). */
  start: number;
  end: number;
}

export interface SplitBody {
  /** Text before the first `## ` heading. */
  head: string;
  sections: Section[];
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;

interface LineInfo {
  line: string;
  offset: number;
  /** True for a fence's opening line, its content and its closing line. */
  code: boolean;
}

/**
 * Lines of a markdown text with their offsets and whether they are inside a code fence. A fence closes on the same
 * character, at least as long as the opener, with nothing after it (CommonMark); `open` says a fence is still open at the end.
 */
function scanLines(body: string): { lines: LineInfo[]; open: { ch: string; len: number } | null } {
  const lines: LineInfo[] = [];
  let open: { ch: string; len: number } | null = null;
  let offset = 0;
  for (const line of body.split('\n')) {
    let code = open !== null;
    if (open === null) {
      const f = FENCE_OPEN.exec(line);
      if (f && !(f[1]![0] === '`' && f[2]!.includes('`'))) {
        open = { ch: f[1]![0]!, len: f[1]!.length };
        code = true;
      }
    } else {
      const c = FENCE_CLOSE.exec(line);
      if (c && c[1]![0] === open.ch && c[1]!.length >= open.len) open = null;
    }
    lines.push({ line, offset, code });
    offset += line.length + 1;
  }
  return { lines, open };
}

/** Find `## Name` headings outside code fences. */
export function splitSections(body: string): SplitBody {
  const found: { name: string; start: number; textStart: number }[] = [];
  for (const { line, offset, code } of scanLines(body).lines) {
    if (code) continue;
    const h = /^## (.+?)\s*$/.exec(line);
    if (h) found.push({ name: h[1]!, start: offset, textStart: offset + line.length + 1 });
  }
  const sections: Section[] = found.map((s, i) => {
    const end = i + 1 < found.length ? found[i + 1]!.start : body.length;
    return { name: s.name, start: s.start, end, text: body.slice(Math.min(s.textStart, end), end).trim() };
  });
  const head = (found.length ? body.slice(0, found[0]!.start) : body).trim();
  return { head, sections };
}
