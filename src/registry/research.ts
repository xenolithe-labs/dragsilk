// A research topic of a project (`docs/research/<topic>/README.md`, design note 10.4, contract P14): title from the first
// heading, date from its "Date:" line, summary from its first paragraph under "What it means" / "Result" / "Summary" (else
// the first paragraph), the optional front matter of P14, and the ids its text names. Pure: text in, values out.
import { parseDocument, TrackerError } from '../lib/frontmatter.ts';
import { BUG_ID } from '../git/patterns.ts';
import { clean, pathProblem } from '../git/safe.ts';
import { FEATURE_ID_RE, MAX_FEATURE_ID } from './read.ts';

export const MAX_README = 512 * 1024;
const FRONT_KEYS = ['about', 'initiatives', 'bugs', 'superseded_by'] as const;
const MAX_LIST = 100;

export interface ResearchFront {
  about: string[];
  initiatives: string[];
  bugs: string[];
  supersededBy: string | null;
}

export interface TextRefs {
  features: string[];
  initiatives: string[];
  items: string[];
  bugs: string[];
  decisions: string[];
}

export interface ResearchDoc {
  title: string;
  date: string | null;
  summary: string;
  front: ResearchFront | null;
  /** Lines for the doctor about the front matter itself (unknown key, not a list of strings). */
  frontIssues: string[];
  refs: TextRefs;
}

const strList = (v: unknown, key: string, issues: string[]): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
    issues.push(`front matter "${key}" must be a plain list of strings`);
    return [];
  }
  if (v.length > MAX_LIST) issues.push(`front matter "${key}" has more than ${MAX_LIST} entries: the rest are not read`);
  return (v as string[]).slice(0, MAX_LIST).map((s) => clean(s, 200)).filter((s) => s !== '');
};

/** The text of a README without its front matter, and the front matter: a README with none still imports (P14, first condition). */
function split(text: string): { body: string; front: ResearchFront | null; issues: string[] } {
  const issues: string[] = [];
  if (!text.replace(/^﻿/, '').startsWith('---\n') && !text.startsWith('---\r\n')) return { body: text, front: null, issues };
  try {
    const p = parseDocument(text.replace(/^﻿/, ''));
    for (const k of Object.keys(p.fm)) if (!(FRONT_KEYS as readonly string[]).includes(k)) issues.push(`front matter key "${clean(k, 40)}" is not one of ${FRONT_KEYS.join(', ')}`);
    const sup = p.fm['superseded_by'];
    if (sup !== undefined && sup !== null && typeof sup !== 'string') issues.push('front matter "superseded_by" must be one folder path');
    return {
      body: p.body,
      front: { about: strList(p.fm['about'], 'about', issues), initiatives: strList(p.fm['initiatives'], 'initiatives', issues), bugs: strList(p.fm['bugs'], 'bugs', issues), supersededBy: typeof sup === 'string' ? clean(sup, 300) : null },
      issues,
    };
  } catch (e) {
    issues.push(e instanceof TrackerError ? `front matter not read: ${clean(e.message, 120)}` : 'front matter not read');
    // the body after the second --- line, so the title still reads
    const end = text.indexOf('\n---', 4);
    return { body: end > 0 ? text.slice(end + 4) : text, front: null, issues };
  }
}

/** Every line is cut before any pattern meets it (H2 of SECURITY-S2): the cost of a line is bounded whatever it holds. */
const MAX_LINE = 300;

/** The text of a `# Title` line (closing hashes and blanks dropped), or null when the line is not a level-1 heading. Linear. */
function titleOf(line: string): string | null {
  if (line.charCodeAt(0) !== 0x23) return null;
  const c = line.charCodeAt(1);
  if (!(c === 0x20 || c === 0x09)) return null;
  let end = line.length;
  while (end > 1 && (line[end - 1] === ' ' || line[end - 1] === '\t' || line[end - 1] === '#' || line[end - 1] === '\r')) end--;
  const t = line.slice(1, end).trim();
  return t === '' ? null : t;
}

const SUMMARY_HEAD = /^#{1,6}\s*(what it means|result|results|summary|tl;?dr)\b/i;

function paragraphsAfter(lines: string[], from: number): string {
  const out: string[] = [];
  let i = from;
  while (i < lines.length && lines[i]!.trim() === '') i++;
  for (; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trim() === '' || /^#{1,6}\s/.test(l)) break;
    out.push(l.trim());
  }
  return out.join(' ');
}

export function parseResearch(folder: string, text: string, knownFeatures: ReadonlySet<string>): ResearchDoc {
  const { body, front, issues } = split(text.length > MAX_README ? text.slice(0, MAX_README) : text);
  const lines = body.replace(/\r\n/g, '\n').split('\n').map((l) => (l.length > MAX_LINE ? l.slice(0, MAX_LINE) : l));
  let title = '';
  let titleAt = -1;
  let inFence = false;
  for (const [i, l] of lines.entries()) {
    if (/^(```|~~~)/.test(l)) inFence = !inFence;
    const t = !inFence ? titleOf(l) : null;
    if (t !== null) {
      title = t;
      titleAt = i;
      break;
    }
  }
  let date: string | null = null;
  for (const l of lines.slice(0, 20)) {
    const m = /^\**Date:?\**:?\s*(.{1,40})$/i.exec(l.trim());
    if (m) {
      date = clean(m[1]!.replace(/\*+/g, ''), 40) || null;
      break;
    }
  }
  let summary = '';
  const head = lines.findIndex((l) => SUMMARY_HEAD.test(l));
  if (head >= 0) summary = paragraphsAfter(lines, head + 1);
  if (summary === '') {
    // the first paragraph after the title that is not the date line
    let i = titleAt + 1;
    for (; i < lines.length; i++) {
      const l = lines[i]!.trim();
      if (l === '' || /^\**Date:?\**:?/i.test(l) || /^#{1,6}\s/.test(l) || /^[-*]\s*\**Date/i.test(l)) continue;
      break;
    }
    summary = paragraphsAfter(lines, i);
  }
  const refs = textRefs(body, knownFeatures);
  return { title: clean(title || folder.replace(/-/g, ' '), 200), date, summary: clean(summary.replace(/[`*_]/g, ''), 1000), front, frontIssues: issues, refs };
}

const MAX_REFS = 40;

/** The ids a text names, in order of first mention. Only features the registry knows; the tracker ids are checked against the graph by the caller. */
export function textRefs(text: string, knownFeatures: ReadonlySet<string>): TextRefs {
  const body = text.length > MAX_README ? text.slice(0, MAX_README) : text;
  const out: TextRefs = { features: [], initiatives: [], items: [], bugs: [], decisions: [] };
  const add = (list: string[], v: string): void => {
    if (list.length < MAX_REFS && !list.includes(v)) list.push(v);
  };
  for (const m of body.matchAll(/(?<![A-Za-z0-9._/-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+(?![A-Za-z0-9-])/g)) {
    const id = m[0];
    if (id.length <= MAX_FEATURE_ID && FEATURE_ID_RE.test(id) && knownFeatures.has(id)) add(out.features, id);
  }
  for (const m of body.matchAll(/(?<![A-Za-z0-9-])P-\d{3,6}(?![A-Za-z0-9-])/g)) add(out.initiatives, m[0]);
  for (const m of body.matchAll(/(?<![A-Za-z0-9-])I-\d{3,6}(?![A-Za-z0-9-])/g)) add(out.items, m[0]);
  for (const m of body.matchAll(/(?<![A-Za-z0-9-])W\d{1,6}(?![A-Za-z0-9/-])/g)) add(out.decisions, m[0]);
  for (const m of body.matchAll(/(?<![A-Za-z0-9-])BUG-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*/g)) if (BUG_ID.test(m[0])) add(out.bugs, m[0]);
  return out;
}

/** The topic name of a topic folder path (`<folder>/<topic>`) of the repository's research folder, or null. */
export function topicOf(path: string, folder: string): string | null {
  if (folder === '' || !path.startsWith(`${folder}/`)) return null;
  const topic = path.slice(folder.length + 1);
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(topic) ? topic : null;
}

/** A `<folder>/<topic>` folder (the repository's research folder) named by a front matter `superseded_by`, or null. */
export function researchFolder(v: string, folder: string): string | null {
  const p = v.replace(/\/+$/, '');
  if (topicOf(p, folder) === null || pathProblem(p) !== null) return null;
  return p;
}

/** What the import keeps of a README that is not shown (a secret, a denied name, not a plain file): the topic name as the title, and nothing that came from the file. */
export function hiddenResearch(topic: string): ResearchDoc {
  return { title: clean(topic, 200), date: null, summary: '', front: null, frontIssues: [], refs: { features: [], initiatives: [], items: [], bugs: [], decisions: [] } };
}
