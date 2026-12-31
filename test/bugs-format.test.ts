// `bug` format 1 (FORMATS.md 2): the reader takes the id shape from the profile, makes five keys optional with defaults,
// requires no section, and never repeats a file's text in a problem line.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bugFrontMatterSchema, parseBugFile, DEFAULT_BUG_RULES } from '../src/lib/bugs.ts';
import { repoRoot } from '../src/env.ts';
import { bugSchemaText } from '../scripts/gen-schemas.ts';

const file = (front: string, body = '\nFree text.\n'): string => `---\n${front}\n---\n${body}`;
const MINIMAL = 'id: BUG-export-drops-last-line\ntitle: The export drops the last line\nstatus: open\nfound: 2026-12-30';
const NAME = 'BUG-export-drops-last-line.md';

describe('bug format 1: what is read', () => {
  it('a minimal file (id, title, status, found) is read with the defaults', () => {
    expect(parseBugFile(NAME, file(MINIMAL))).toEqual({
      fields: { id: 'BUG-export-drops-last-line', title: 'The export drops the last line', severity: 'unknown', status: 'open', kind: 'product', area: '', found: '2026-12-30', source: '', fixed_in: '' },
      problems: [],
      notes: [],
    });
  });

  it("the full form of a long-lived project (nine keys, three sections) gives the fields the old parser gave (pinned from 8721a05)", () => {
    const text = `---
id: BUG-20261201-export-drops-last-line
title: The export drops the last line of a file
severity: major
status: fixed
kind: test
area: export
found: 2026-12-01
source: review
fixed_in: abc1234 fix/export-line
---

## What happens

The last line is missing.

## How to see it

Export a file with three lines.

## Why it is not fixed

Not applicable.
`;
    expect(parseBugFile('BUG-20261201-export-drops-last-line.md', text)).toEqual({
      fields: { id: 'BUG-20261201-export-drops-last-line', title: 'The export drops the last line of a file', severity: 'major', status: 'fixed', kind: 'test', area: 'export', found: '2026-12-01', source: 'review', fixed_in: 'abc1234 fix/export-line' },
      problems: [],
      notes: [],
    });
  });

  it('a file without sections is accepted, and so is any source word, format: 1 and an empty fixed bug', () => {
    expect(parseBugFile(NAME, file(`${MINIMAL.replace('status: open', 'status: fixed')}\nformat: 1\nsource: owner`)).problems).toEqual([]);
    expect(parseBugFile(NAME, file(`${MINIMAL}\nsource: customer-call`), DEFAULT_BUG_RULES).fields?.source).toBe('customer-call');
    expect(parseBugFile(NAME, file(`${MINIMAL.replace('status: open', 'status: wontfix')}`)).problems).toEqual([]);
  });

  it('empty optional values take the defaults', () => {
    const f = parseBugFile(NAME, file(`${MINIMAL}\nseverity:\nkind:\narea:\nsource:\nfixed_in:`)).fields;
    expect(f).toMatchObject({ severity: 'unknown', kind: 'product', area: '', source: '', fixed_in: '' });
  });

  it("the profile's id pattern is applied", () => {
    const strict = { idPattern: /^BUG-\d{8}-[a-z]+$/ };
    expect(parseBugFile(NAME, file(MINIMAL), strict).problems).toEqual(["id is missing or does not match the project's id pattern"]);
    const text = file(MINIMAL.replace('BUG-export-drops-last-line', 'BUG-20261230-export'));
    expect(parseBugFile('BUG-20261230-export.md', text, strict).problems).toEqual([]);
    const loose = { idPattern: /^[A-Z]+-\d+$/ };
    expect(parseBugFile('ISSUE-12.md', file(MINIMAL.replace('BUG-export-drops-last-line', 'ISSUE-12')), loose).problems).toEqual([]);
  });
});

describe('bug format 1: what is refused', () => {
  const SECRET_WORD = 'zebra-quartz-9';
  it.each([
    ['an unknown key', `${MINIMAL}\nowner: x`, 'front matter key "owner" is not a known key'],
    ['a bad status', MINIMAL.replace('status: open', `status: ${SECRET_WORD}`), 'status is not valid'],
    ['a bad severity', `${MINIMAL}\nseverity: ${SECRET_WORD}`, 'severity is not valid'],
    ['a bad date', MINIMAL.replace('2026-12-30', `${SECRET_WORD}`), 'found is not YYYY-MM-DD'],
    ['a bad kind', `${MINIMAL}\nkind: ${SECRET_WORD}`, 'kind is not product or test'],
    ['a bad source', `${MINIMAL}\nsource: Not One Word ${SECRET_WORD}`, 'source is not one lower case word'],
    ['an id that differs from the file name', MINIMAL.replace('last-line', `other-${SECRET_WORD}`), 'id is not the file name'],
    ['format 2', `${MINIMAL}\nformat: 2`, 'format is not 1 (this reader reads format 1)'],
  ])('%s is refused and the problem line does not repeat the file', (_n, front, line) => {
    const p = parseBugFile(NAME, file(front));
    expect(p.fields).toBeNull();
    expect(p.problems).toContain(line);
    expect(p.problems.join('\n')).not.toContain(SECRET_WORD);
  });

  it('a missing required key is named, a repeated key is named once', () => {
    expect(parseBugFile(NAME, file('id: BUG-export-drops-last-line\nstatus: open\nfound: 2026-12-30')).problems).toEqual(['no title']);
    expect(parseBugFile(NAME, file(`${MINIMAL}\ntitle: again`)).problems).toEqual(['front matter key "title" appears more than once']);
  });

  it('a secret in a header field is withheld, not stored (the id is refused)', () => {
    const key = ['AK', 'IA', 'IOSFODNN7EXAMPLE'].join('');
    const p = parseBugFile(NAME, file(`${MINIMAL}\narea: ${key}\nfixed_in: token ${key}`));
    expect(p.fields?.area).toBe('not shown');
    expect(p.fields?.fixed_in).toBe('not shown');
    expect(JSON.stringify(p)).not.toContain(key);
    const asId = parseBugFile(`BUG-${key}.md`, file(MINIMAL.replace('BUG-export-drops-last-line', `BUG-${key}`)));
    expect(asId.fields).toBeNull();
    expect(JSON.stringify(asId)).not.toContain(key);
  });
});

// The design reference (design/open-source/slice-3/) is private: only the development checkout has it, so the comparison with it runs there only.
const BUG_DESIGN = join(repoRoot, 'design', 'open-source', 'slice-3', 'bug.schema.json');
describe('schema/bug.schema.json', () => {
  it('is the generated file', () => {
    expect(readFileSync(join(repoRoot, 'schema', 'bug.schema.json'), 'utf8')).toBe(bugSchemaText());
  });
  it.skipIf(!existsSync(BUG_DESIGN))('agrees with the design file', () => {
    const committed = readFileSync(join(repoRoot, 'schema', 'bug.schema.json'), 'utf8');
    const design = JSON.parse(readFileSync(BUG_DESIGN, 'utf8')) as Record<string, unknown>;
    const gen = JSON.parse(committed) as Record<string, unknown>;
    const strip = (o: unknown): unknown => (Array.isArray(o) ? o.map(strip) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k, v]) => !(k === 'type' && v === 'string' && 'enum' in o)).map(([k, v]) => [k, strip(v)])) : o);
    expect(strip(gen)).toEqual(strip(design));
  });

  it('builds with a project pattern', () => {
    expect(bugFrontMatterSchema(/^X-\d+$/).safeParse({ id: 'X-1', title: 't', status: 'open', found: '2026-01-01' }).success).toBe(true);
  });
});
