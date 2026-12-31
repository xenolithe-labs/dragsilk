import { describe, expect, it } from 'vitest';
import { repoNamed, reposOf, type TrackerConfig } from '../src/config.ts';
import { NO_PROFILE_REFERENCE } from '../src/profile/lines.ts';
import { runBackup } from '../src/ops/backup.ts';
import { watchedFolders } from '../src/env.ts';

const base = { reference_checkouts: [], next_w: 1, port: 4600 } as unknown as TrackerConfig;

describe('neutral defaults: what the code assumes when a setting is absent', () => {
  it('names no repository when the settings name none', () => {
    expect(reposOf(base)).toEqual([]);
    expect(repoNamed(base, undefined)).toBeUndefined();
    expect(watchedFolders(base)).toEqual([]);
  });

  it('names the one repository `repo` after its folder, and the project after the repository or default_project', () => {
    const one = reposOf({ ...base, repo: '/work/My_App' });
    expect(one.map((r) => [r.name, r.project])).toEqual([['my-app', 'my-app']]);
    expect(reposOf({ ...base, repo: '/work/app', default_project: 'shop' })[0]!.project).toBe('shop');
  });

  it('takes `repos` as they are, and finds the repository an importer setting names', () => {
    const cfg = { ...base, repos: [{ name: 'api', path: '/w/api' }, { name: 'web', path: '/w/web', project: 'site' }] } as TrackerConfig;
    expect(reposOf(cfg).map((r) => [r.name, r.project])).toEqual([['api', 'api'], ['web', 'site']]);
    expect(repoNamed(cfg, undefined)?.name).toBe('api');
    expect(repoNamed(cfg, 'web')?.name).toBe('web');
    expect(repoNamed(cfg, 'missing')).toBeUndefined();
  });

  it('has no reference branch, no screen-less areas and no backup folder of its own', async () => {
    expect(NO_PROFILE_REFERENCE).toBe('HEAD');
    const r = await runBackup({ config: base, dataDir: '/nonexistent', homeDir: '/nonexistent', driver: null });
    expect(r.mounted).toBe(false);
    expect(r.text).toMatch(/backup_dir/);
  });
});
