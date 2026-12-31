// R4-6: the db:up lock folder is one for the whole computer, so a second user must be able to make a lock in it: db:up makes it mode 1777 (like
// /tmp), whatever the umask, and sets a folder of its own that has another mode.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureLockDir, holdDbLocks } from '../scripts/db-lock.ts';

const base = mkdtempSync(join(tmpdir(), 'dragsilk-lock-mode-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const mode = (d: string): number => statSync(d).mode & 0o7777;

describe('the db:up lock folder', () => {
  it('is made mode 1777 under a umask that would cut it, and a folder of ours with another mode is set to 1777', async () => {
    const old = process.umask(0o022);
    try {
      const made = join(base, 'new', 'locks');
      const release = await holdDbLocks({ project: 'dragsilk-db-mode01', homeDir: join(base, 'home'), lockDir: made }, () => undefined, 1_000);
      release();
      expect(mode(made)).toBe(0o1777);
      const narrow = join(base, 'narrow');
      mkdirSync(narrow);
      chmodSync(narrow, 0o755);
      ensureLockDir(narrow);
      expect(mode(narrow)).toBe(0o1777);
    } finally {
      process.umask(old);
    }
  });
});
