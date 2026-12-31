// The project profile's schema (src/profile/schema.ts): every default, every refusal names the file and the setting, the generated
// JSON Schema is the committed one and agrees with the design reference.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProfile } from '../src/profile/schema.ts';
import { PROJECT_SCHEMA_FILE, projectSchemaText } from '../scripts/gen-schemas.ts';
import { ROOT } from './helpers.ts';

const F = '/home/x/projects/acme/project.json';
const base = { format: 1, id: 'acme' };
const repo = { name: 'acme-app', path: '/work/acme-app' };
const refused = (v: unknown): string => {
  try {
    parseProfile(v, F);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('the profile was accepted');
};

describe('profile schema: the defaults of format 1', () => {
  it('a profile with only format and id has no repository, the default contract and no source', () => {
    const p = parseProfile(base, F);
    expect(p.repos).toEqual([]);
    expect(p.sources).toEqual({});
    expect(p.commit).toEqual({ work_trailer: 'Work', issue_trailer: 'Bug', work_slug_pattern: '^[a-z0-9][a-z0-9-]{0,99}$', issue_id_pattern: '^BUG-[A-Za-z0-9-]{1,200}$', rule_start: 'all' });
  });

  it('a repository gets main as reference and only release branch, v{version} tags, no checkouts and no worktrees folder', () => {
    const r = parseProfile({ ...base, repos: [repo] }, F).repos[0]!;
    expect(r).toEqual({ ...repo, reference_branch: 'main', release_branches: ['main'], tag_pattern: 'v{version}', checkouts: [] });
  });

  it('each source gets its defaults', () => {
    const s = parseProfile({ ...base, repos: [repo], sources: { bugs: { repo: 'acme-app' }, features: { repo: 'acme-app' }, runs: {}, research: { repo: 'acme-app' } } }, F).sources;
    expect(s.bugs).toEqual({ repo: 'acme-app', path: '.dragsilk/bugs', areas_without_picture: [], require_pictures: false });
    expect(s.features).toEqual({ repo: 'acme-app', location: 'repo', generated_documents: [], shared_file_features: 8 });
    expect(s.runs).toEqual({ tiers: [] });
    expect(s.research).toEqual({ repo: 'acme-app', path: 'docs/research' });
  });
});

describe('profile schema: every refusal names the file, the setting and what is allowed', () => {
  const cases: [string, unknown, RegExp][] = [
    ['another format', { ...base, format: 2 }, /format: must be 1/],
    ['an id of another shape', { ...base, id: 'Acme App' }, /id: id must be lower case letters/],
    ['an unknown setting', { ...base, colour: 'red' }, /unknown setting "colour"/],
    ['a relative path with ..', { ...base, repos: [{ ...repo, worktrees_folder: '../out' }] }, /repos\[0\]\.worktrees_folder: must be a plain relative path/],
    ['{version} twice in a release branch', { ...base, repos: [{ ...repo, release_branches: ['r/{version}/{version}'] }] }, /repos\[0\]\.release_branches\[0\]: must be a branch pattern/],
    ['no release branch at all', { ...base, repos: [{ ...repo, release_branches: [] }] }, /repos\[0\]\.release_branches: /],
    ['a tag pattern without {version}', { ...base, repos: [{ ...repo, tag_pattern: 'release' }] }, /repos\[0\]\.tag_pattern: must hold \{version\} exactly once/],
    ['a reference branch git refuses', { ...base, repos: [{ ...repo, reference_branch: '-x' }] }, /repos\[0\]\.reference_branch: must be a branch name/],
    ['an issue id pattern not starting with ^BUG-', { ...base, commit: { issue_id_pattern: '^ISSUE-[0-9]+$' } }, /commit\.issue_id_pattern: must start with \^BUG-/],
    ['a work slug pattern wider than the default', { ...base, commit: { work_slug_pattern: '^.+$' } }, /commit\.work_slug_pattern: is wider than the default/],
    ['a trailer name of another shape', { ...base, commit: { work_trailer: 'work item' } }, /commit\.work_trailer: must be a trailer name/],
    ['a rule start of another shape', { ...base, commit: { rule_start: 'none' } }, /commit\.rule_start: must be "all"/],
    ['a tier level that does not exist', { ...base, sources: { runs: { tiers: [{ name: 'unit', level: 'nightly', test: true }] } } }, /sources\.runs\.tiers\[0\]\.level: must be one of slice, merge, batch, release, on-demand/],
    ['a features location that does not exist', { ...base, sources: { features: { repo: 'a', location: 'web' } } }, /sources\.features\.location: must be "repo" or "profile"/],
  ];
  for (const [what, value, want] of cases) {
    it(what, () => {
      const msg = refused(value);
      expect(msg).toMatch(want);
      expect(msg.startsWith(`${F}: `)).toBe(true);
    });
  }

  it('a LATER key (stages, vocab, brief) is refused as not supported yet, never ignored', () => {
    for (const k of ['stages', 'vocab', 'brief']) expect(refused({ ...base, [k]: [] })).toBe(`${F}: "${k}" is not supported yet in format 1: remove it`);
  });

  it('a narrower issue id pattern is accepted', () => {
    expect(parseProfile({ ...base, commit: { issue_id_pattern: '^BUG-\\d{8}-[a-z0-9]+$' } }, F).commit.issue_id_pattern).toBe('^BUG-\\d{8}-[a-z0-9]+$');
  });
});

/** Every property path of a JSON Schema with its default, `$ref`s of the design file resolved. */
function shape(schema: Record<string, unknown>, root: Record<string, unknown>, at = ''): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const deref = (s: Record<string, unknown>): Record<string, unknown> => (typeof s['$ref'] === 'string' ? deref(((root['$defs'] as Record<string, unknown>)[(s['$ref'] as string).replace('#/$defs/', '')] as Record<string, unknown>)) : s);
  const walk = (s0: Record<string, unknown>, p: string): void => {
    const s = deref(s0);
    if (p !== '') out.set(p, 'default' in s0 ? s0['default'] : s['default']);
    const props = s['properties'] as Record<string, Record<string, unknown>> | undefined;
    for (const [k, v] of Object.entries(props ?? {})) walk(v, `${p}.${k}`);
    const items = s['items'] as Record<string, unknown> | undefined;
    if (items) walk(items, `${p}[]`);
  };
  walk(schema, at);
  return out;
}

describe('profile schema: the JSON Schema file', () => {
  it('is what the zod schema generates (run node scripts/gen-schemas.ts after a change)', () => {
    expect(readFileSync(PROJECT_SCHEMA_FILE, 'utf8')).toBe(projectSchemaText());
  });

  // the design reference is private (development checkout only)
  it.skipIf(!existsSync(join(ROOT, 'design', 'open-source', 'slice-3', 'project.schema.json')))('has the field names and defaults of the design reference', () => {
    const gen = JSON.parse(projectSchemaText()) as Record<string, unknown>;
    const design = JSON.parse(readFileSync(join(ROOT, 'design', 'open-source', 'slice-3', 'project.schema.json'), 'utf8')) as Record<string, unknown>;
    const g = shape(gen, gen);
    const d = shape(design, design);
    // keys added after the design reference was written: owed_checks (W323 a, D760), sources.runs.path_classes (brief 3e)
    const later = (k: string): boolean => k.startsWith('.owed_checks') || k.startsWith('.sources.runs.path_classes');
    expect([...g.keys()].filter((k) => !later(k)).sort()).toEqual([...d.keys()].sort());
    for (const [k, v] of d) if (v !== undefined) expect([k, g.get(k)]).toEqual([k, v]);
  });
});
