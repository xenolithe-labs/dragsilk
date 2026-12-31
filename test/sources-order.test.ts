// The source runners, in the order the sync calls them; a source that is not configured has no runner.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { App } from '../src/graph/core.ts';
import { sourcesOf } from '../src/sources/index.ts';
import { cleanup, tmp } from './helpers.ts';

afterAll(() => cleanup());

// a repository folder that exists (the registry repository is the configured one when its folder is there)
const appOf = (config: Record<string, unknown>): App => ({ config }) as unknown as App;
const keys = (app: App): string[] => sourcesOf(app).map((s) => s.key);

describe('sourcesOf', () => {
  it('runs bugs, features, research, runs in that order when a repository and the registry are configured', () => {
    const repo = join(tmp(), 'repo');
    mkdirSync(repo, { recursive: true });
    expect(keys(appOf({ repo, repos: [{ name: 'acme-app', path: repo }], reference_checkouts: [] }))).toEqual(['bugs', 'features', 'research', 'runs']);
  });

  it('has no bugs runner without a `repo`, and no features runner without a repository', () => {
    expect(keys(appOf({ repo: '', repos: [], reference_checkouts: [] }))).toEqual(['runs']);
  });
});
