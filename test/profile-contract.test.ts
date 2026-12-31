// The commit contract helper (src/profile/contract.ts) and its pattern checks.
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTRACT, contractOf } from '../src/profile/contract.ts';
import { ISSUE_ID_REFUSED_SAMPLES, WORK_SLUG_REFUSED_SAMPLES, narrowerProblem, parseProfile } from '../src/profile/schema.ts';
import type { LoadedProfile } from '../src/profile/types.ts';

const loaded = (commit: Record<string, unknown>): LoadedProfile => ({ id: 'acme', dir: '/h/projects/acme', file: '/h/projects/acme/project.json', sha256: '0'.repeat(64), profile: parseProfile({ format: 1, id: 'acme', repos: [{ name: 'acme-app', path: '/w/acme-app' }], commit }, 'project.json') });

describe('contractOf', () => {
  it('the defaults when no profile holds the repository', () => {
    const c = contractOf({ profiles: [] }, 'acme-app');
    expect(c.workTrailer).toBe('Work');
    expect(c.issueTrailer).toBe('Bug');
    expect(c.ruleStart).toBe('all');
    expect(c.workSlug.test('fix-login')).toBe(true);
    expect(c.issueId.test('BUG-20260101-x')).toBe(true);
    expect(contractOf({}, 'acme-app').workSlug.source).toBe(DEFAULT_CONTRACT.workSlug.source);
  });

  it('the profile\'s values for its own repository, the defaults for another', () => {
    const p = loaded({ work_trailer: 'Task', issue_id_pattern: '^BUG-[0-9]+$', rule_start: { marker_file: 'rules/start.json' } });
    const c = contractOf({ profiles: [p] }, 'acme-app');
    expect([c.workTrailer, c.issueTrailer, c.issueId.test('BUG-12'), c.issueId.test('BUG-ab'), c.ruleStart]).toEqual(['Task', 'Bug', true, false, { marker_file: 'rules/start.json' }]);
    expect(contractOf({ profiles: [p] }, 'other').workTrailer).toBe('Work');
  });
});

describe('the patterns may only narrow the defaults', () => {
  it('there are 12 work slug samples, and the default refuses each of them', () => {
    expect(WORK_SLUG_REFUSED_SAMPLES).toHaveLength(12);
    expect(narrowerProblem(DEFAULT_CONTRACT.workSlug.source, WORK_SLUG_REFUSED_SAMPLES)).toBeNull();
    expect(narrowerProblem(DEFAULT_CONTRACT.issueId.source, ISSUE_ID_REFUSED_SAMPLES)).toBeNull();
  });
  it('a wider pattern is named with what it lets in; one that is not a pattern says so', () => {
    expect(narrowerProblem('^[a-z0-9._-]+$', WORK_SLUG_REFUSED_SAMPLES)).toBe('is wider than the default: it accepts "-a", "a.b", "a_b", "aaaaaaaaaaaaaaaaaaaa…"');
    expect(narrowerProblem('(', WORK_SLUG_REFUSED_SAMPLES)).toMatch(/is not a regular expression/);
    expect(narrowerProblem('^[a-z]{1,20}$', WORK_SLUG_REFUSED_SAMPLES)).toBeNull();
  });
  it('an issue id pattern that does not start with ^BUG- is refused, so is a wider one', () => {
    expect(() => loaded({ issue_id_pattern: 'BUG-.*' })).toThrow(/commit\.issue_id_pattern: must start with \^BUG-/);
    expect(() => loaded({ issue_id_pattern: '^BUG-.*' })).toThrow(/commit\.issue_id_pattern: is wider than the default/);
  });
});
