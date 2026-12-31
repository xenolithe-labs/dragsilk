// I-144 group 12: `pnpm sample:remove` looks at the folder first and never fails after it removed the records. Needs the test database.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { removeSample } from '../scripts/sample.ts';
import { ensureProject } from '../src/install/project.ts';
import { buildSampleRepo } from '../src/install/sample.ts';
import { testDriver } from './graph/helper.ts';

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const home = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-sample-'));
  made.push(d);
  return d;
};
const projects = async (d: ReturnType<typeof testDriver>): Promise<number> => {
  const s = d.session();
  try {
    return Number((await s.run(`MATCH (p:Project {id:'sample'}) RETURN count(p) AS c`)).records[0]!.get('c'));
  } finally {
    await s.close();
  }
};

describe('12: sample:remove', () => {
  it('a folder with a commit of the user: the records go, the folder stays, nothing fails', async () => {
    const dir = join(home(), 'sample-project');
    buildSampleRepo(dir);
    writeFileSync(join(dir, 'mine.txt'), 'x\n');
    const env = { PATH: process.env['PATH'] ?? '', GIT_AUTHOR_NAME: 'A Person', GIT_AUTHOR_EMAIL: 'p@example.com', GIT_COMMITTER_NAME: 'A Person', GIT_COMMITTER_EMAIL: 'p@example.com', GIT_CONFIG_GLOBAL: '/dev/null' };
    execFileSync('git', ['-C', dir, 'add', '-A'], { env });
    execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'mine'], { env });
    const d = testDriver();
    const said: string[] = [];
    try {
      await ensureProject(d, 'sample', 'Sample project');
      await removeSample(dir, d, (s) => said.push(s));
      expect(await projects(d)).toBe(0);
      expect(existsSync(dir)).toBe(true);
      expect(said.join('\n')).toMatch(/records are removed and the folder .* is kept: it holds your commits/);
    } finally {
      await d.close();
    }
  });

  it('an untouched sample folder is deleted with the records; no folder is said', async () => {
    const dir = join(home(), 'sample-project');
    buildSampleRepo(dir);
    const d = testDriver();
    const said: string[] = [];
    try {
      await ensureProject(d, 'sample', 'Sample project');
      await removeSample(dir, d, (s) => said.push(s));
      expect(existsSync(dir)).toBe(false);
      expect(said.join('\n')).toContain(`deleted ${dir}`);
      await removeSample(dir, d, (s) => said.push(s));
      expect(said.at(-1)).toBe('there was no sample folder');
    } finally {
      await d.close();
    }
  });
});
