// Where a record's address goes: a release id of any shape is a release page, never a feature page (W173 b, W200 b).
import { describe, expect, it } from 'vitest';
import { parseHash, stableHash } from '../web/src/hash.ts';
import { backlogOf, isBacklog, releaseName, releaseProject } from '../web/src/relname.ts';

describe('stableHash of a release', () => {
  it.each(['0.8.0', 'backlog', 'later', 'after-0.9.0', 'acme-app@0.8.0', 'acme-app@0.10.0', 'beta-app@backlog', 'beta-app@0.1.0'])('%s is a release page', (id) => {
    expect(stableHash(id)).toBe(`#/release/${encodeURIComponent(id)}`);
  });
  it('a feature id and a work slug keep their pages', () => {
    expect(stableHash('visualization.select')).toBe('#/features/visualization.select');
    expect(stableHash('some-work')).toBe('#/work/some-work');
  });
  it('a release address round-trips, also with the @ encoded or not', () => {
    for (const h of ['#/release/acme-app%400.10.0', '#/release/acme-app@0.10.0']) {
      const r = parseHash(h);
      expect(r.page).toBe('release');
      expect(r.id).toBe('acme-app@0.10.0');
    }
  });
});

describe('short names', () => {
  it('shows the version inside a project and finds the shelf of a project', () => {
    expect(releaseName('acme-app@0.8.0')).toBe('0.8.0');
    expect(releaseName('0.8.0')).toBe('0.8.0');
    expect(releaseProject('beta-app@backlog')).toBe('beta-app');
    expect(isBacklog('beta-app@backlog')).toBe(true);
    expect(isBacklog('acme-app@later')).toBe(false);
    expect(backlogOf('beta-app@0.1.0')).toBe('beta-app@backlog');
    expect(backlogOf('0.8.0')).toBe('backlog');
  });
});
