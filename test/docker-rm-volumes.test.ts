// Every container this code or its tests remove goes with its anonymous volumes (`docker rm -v`). The Neo4j image declares volumes, so a container
// removed without -v leaves an anonymous volume behind each time: test runs left hundreds of them (93 GB) and filled the disk once. `-v` never
// removes a named volume (a database's records stay in `<container>-data`). The public pages teach the same command.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './helpers.ts';

const SELF = 'test/docker-rm-volumes.test.ts';
const FOLDERS = ['scripts', 'src', 'test', 'bin', 'public-docs', 'docs'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (n === 'node_modules' || n.startsWith('.')) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|sh|md)$/.test(n) ? [p] : [];
  });
}

/** The container removals of one file's text that do not remove the anonymous volumes, as `line: text`. */
export function removalsWithoutVolumes(text: string): string[] {
  const bad: string[] = [];
  text.split('\n').forEach((line, i) => {
    // a comment that tells what happened (`docker rm` by hand) is no removal
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    // code: run('docker', ['rm', ...]) or a docker('rm', ...) helper; shell and prose: `docker rm ...`
    const calls = [...line.matchAll(/docker['"`]?\s*,\s*\[\s*'rm'([^\]]*)\]|docker\(\s*'rm'([^)]*)\)|\bdocker rm\b([^`;&|\n]*)/g)];
    for (const m of calls) {
      const args = m[1] ?? m[2] ?? m[3] ?? '';
      if (!/(^|[\s,'"])-(v|fv|vf)\b|--volumes/.test(args)) bad.push(`${i + 1}: ${line.trim().slice(0, 160)}`);
    }
  });
  return bad;
}

describe('a removed container takes its anonymous volumes with it', () => {
  it('the finder sees a removal without -v and accepts one with it', () => {
    expect(removalsWithoutVolumes(`await run('docker', ['rm', '-f', name]);`)).toHaveLength(1);
    expect(removalsWithoutVolumes(`await docker('rm', '-f', name);`)).toHaveLength(1);
    expect(removalsWithoutVolumes('   docker rm dragsilk-db-1a2b3c')).toHaveLength(1);
    expect(removalsWithoutVolumes(`await run('docker', ['rm', '-f', '-v', name]);`)).toEqual([]);
    expect(removalsWithoutVolumes(`await docker('rm', '-f', '-v', name);`)).toEqual([]);
    expect(removalsWithoutVolumes('docker rm -f -v "$runner"')).toEqual([]);
    expect(removalsWithoutVolumes(`await run('docker', ['network', 'rm', x]); await run('docker', ['volume', 'rm', y]);`)).toEqual([]);
  });

  it('no file of the code, the tests or the pages removes a container without -v', () => {
    // public-docs/ is only in the development checkout (the public tree has its pages in docs/ and at the root)
    const found = FOLDERS.filter((d) => existsSync(join(ROOT, d))).flatMap((d) => files(join(ROOT, d)))
      .filter((f) => relative(ROOT, f) !== SELF)
      .flatMap((f) => removalsWithoutVolumes(readFileSync(f, 'utf8')).map((l) => `${relative(ROOT, f)}:${l}`));
    expect(found).toEqual([]);
  });
});
