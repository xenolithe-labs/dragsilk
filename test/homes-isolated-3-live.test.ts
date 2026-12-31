// A second data home that is still there is seen as live by the two checks that may take something over from a home that is gone: the database
// mark (markerProblem, used by db:adopt) and the backup folder's owner (claimBackupDir). The other home is made by the product's own code
// (parseEnv + ensureHome), not by a file this test names, so a settings file name in those checks that differs from the one a home really has
// (after a rename, for one) makes this test fail: every live home would look gone and could be taken over.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { markerProblem } from '../src/db/ownership.ts';
import { homeIdOf, parseEnv } from '../src/env.ts';
import { ensureHome } from '../src/home.ts';
import { claimBackupDir } from '../src/ops/backup.ts';

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A data home made the way `pnpm start` makes one; returns its folder and its settings file. */
function liveHome(): { home: string; settings: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dragsilk-live-home-')));
  made.push(base);
  const env = parseEnv({ DRAGSILK_HOME: join(base, 'home') });
  ensureHome(env);
  return { home: env.homeDir, settings: env.configPath };
}

describe('another data home that is still there is live', () => {
  it('db:adopt never takes a database over from a live home; once that home is gone it may', () => {
    const other = liveHome();
    const me = liveHome();
    const mark = { id: homeIdOf(other.home), path: other.home };
    expect(markerProblem(mark, me.home, { what: 'the database', adopting: true })).toMatch(/belongs to the data home .* \(its mark says so\)/);
    rmSync(other.settings);
    expect(markerProblem(mark, me.home, { what: 'the database', adopting: true })).toBeNull();
  });

  it('a backup folder owned by a live home is refused; once that home is gone it is taken over', () => {
    const other = liveHome();
    const me = liveHome();
    const dir = join(me.home, 'shared-backup');
    claimBackupDir(dir, other.home);
    expect(() => claimBackupDir(dir, me.home)).toThrow(/belongs to the data home .*Nothing was copied/);
    rmSync(other.settings);
    expect(() => claimBackupDir(dir, me.home)).not.toThrow();
  });
});
