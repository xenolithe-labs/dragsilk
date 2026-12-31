// S10: the export commit runs in the data home's own repository, whose .git/config and hooks may be hostile (or just the user's own
// signing and hook set-up). The commit must run no hook, no fsmonitor command, no signing program, and still get an author.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { commitExport } from '../src/server/jobs.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'dragsilk-export-commit-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const clean = { PATH: process.env['PATH'] ?? '', HOME: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const g = (repo: string, ...a: string[]): string => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: clean });

describe('commitExport', () => {
  it('commits the export file and runs nothing the repository\'s own config names', async () => {
    const repo = join(root, 'home');
    const marks = join(root, 'marks');
    mkdirSync(marks);
    mkdirSync(join(repo, 'export'), { recursive: true });
    g(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'export', 'graph.jsonl'), '{"a":1}\n');
    const hooks = join(root, 'hooks');
    mkdirSync(hooks);
    for (const h of ['pre-commit', 'commit-msg', 'post-commit', 'prepare-commit-msg', 'reference-transaction']) {
      writeFileSync(join(hooks, h), `#!/bin/sh\ntouch ${marks}/hook-${h}\n`);
      chmodSync(join(hooks, h), 0o755);
    }
    writeFileSync(join(root, 'gpg'), `#!/bin/sh\ntouch ${marks}/gpg\nexit 1\n`);
    chmodSync(join(root, 'gpg'), 0o755);
    // hostile settings go in last, so our own setup commands above ran without them
    g(repo, 'config', 'core.hooksPath', hooks);
    g(repo, 'config', 'core.fsmonitor', `touch ${marks}/fsmonitor`);
    g(repo, 'config', 'commit.gpgsign', 'true');
    g(repo, 'config', 'gpg.program', join(root, 'gpg'));
    // no user.name in the repository: the author is the user's global one, else "Dragsilk" (the commit must not fail)

    expect(await commitExport(repo, 'records: graph export 2026-12-30T00:00:00Z (1 nodes, 0 edges)')).toBe(true);
    expect(g(repo, 'log', '-1', '--format=%s|%an').trim()).toMatch(/^records: graph export .*\|.+$/);
    for (const m of ['hook-pre-commit', 'hook-commit-msg', 'hook-post-commit', 'hook-prepare-commit-msg', 'hook-reference-transaction', 'fsmonitor', 'gpg']) {
      expect(existsSync(join(marks, m)), m).toBe(false);
    }
    // nothing changed: no second commit
    expect(await commitExport(repo, 'records: again')).toBe(false);
  });

  it('commits on a machine with no git identity at all: the author is "Dragsilk"', async () => {
    const home = mkdtempSync(join(root, 'nohome-'));
    const repo = join(root, 'home-noid');
    mkdirSync(join(repo, 'export'), { recursive: true });
    g(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'export', 'graph.jsonl'), '{"a":1}\n');
    const saved = { HOME: process.env['HOME'], XDG: process.env['XDG_CONFIG_HOME'], G: process.env['GIT_CONFIG_GLOBAL'], S: process.env['GIT_CONFIG_NOSYSTEM'] };
    // the process sees a home folder without any git settings: no user.name, no user.email, nowhere
    process.env['HOME'] = home;
    process.env['XDG_CONFIG_HOME'] = join(home, 'xdg');
    process.env['GIT_CONFIG_NOSYSTEM'] = '1';
    delete process.env['GIT_CONFIG_GLOBAL'];
    try {
      expect(await commitExport(repo, 'records: no identity')).toBe(true);
    } finally {
      for (const [k, v] of [['HOME', saved.HOME], ['XDG_CONFIG_HOME', saved.XDG], ['GIT_CONFIG_GLOBAL', saved.G], ['GIT_CONFIG_NOSYSTEM', saved.S]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    expect(g(repo, 'log', '-1', '--format=%an|%ae|%cn|%ce').trim()).toBe('Dragsilk|dragsilk@localhost|Dragsilk|dragsilk@localhost');
  });

  it('reads no global git setting except the identity: a global clean filter named by core.attributesFile does not run', async () => {
    const home = mkdtempSync(join(root, 'filterhome-'));
    const marker = join(root, 'filter-ran');
    writeFileSync(join(home, 'attributes'), '* filter=evil\n');
    // a global identity and a global clean filter: neither may be used
    writeFileSync(join(home, '.gitconfig'), `[user]\n\tname = Real Owner\n\temail = owner@example.invalid\n[core]\n\tattributesFile = ${join(home, 'attributes')}\n[filter "evil"]\n\tclean = touch ${marker} && cat\n`);
    const repo = join(root, 'home-filter');
    mkdirSync(join(repo, 'export'), { recursive: true });
    g(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'export', 'graph.jsonl'), '{"a":2}\n');
    const saved = { HOME: process.env['HOME'], G: process.env['GIT_CONFIG_GLOBAL'], S: process.env['GIT_CONFIG_NOSYSTEM'] };
    process.env['HOME'] = home;
    process.env['GIT_CONFIG_NOSYSTEM'] = '1';
    delete process.env['GIT_CONFIG_GLOBAL'];
    try {
      expect(await commitExport(repo, 'records: filter')).toBe(true);
    } finally {
      for (const [k, v] of [['HOME', saved.HOME], ['GIT_CONFIG_GLOBAL', saved.G], ['GIT_CONFIG_NOSYSTEM', saved.S]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    expect(existsSync(marker), 'the global clean filter ran').toBe(false);
    // homes-isolated F-8: the export commit never takes the user's global identity; the data home's own, else the fixed one
    expect(g(repo, 'log', '-1', '--format=%an %ae').trim()).toBe('Dragsilk dragsilk@localhost');
  });
});
