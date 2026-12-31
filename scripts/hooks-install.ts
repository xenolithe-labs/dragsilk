// `pnpm hooks:install`: installs the commit-msg hook of this repository (scripts/git-hooks/commit-msg) into the hooks folder of the repository you
// are in: its OWN hooks folder (`<git common dir>/hooks`), the rule of project:init (`hooksPlan`): a global or system core.hooksPath is never
// written; when one is set, the repository gets a local core.hooksPath to its own folder. Git keeps ONE hooks folder for a repository and all its worktrees, so installing from any worktree
// installs it for every one of them; the hook runs the checker of THIS install (its absolute path is written into the hook), never a file of
// the repository being committed in.
//   node scripts/hooks-install.ts [--dir <hooks folder>] [--force]
// Run it from your own checkout, never from a worktree of a branch you have not read: the hook runs the checker of the checkout that installed it.
// --dir installs somewhere else (a test uses it, with `git -c core.hooksPath=<dir>`); --force replaces a commit-msg hook that is not ours.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { homeOf } from '../src/env.ts';
import { hooksPlan } from '../src/install/hooks-plan.ts';

const SOURCE = resolve(import.meta.dirname, 'git-hooks', 'commit-msg');
const CHECKER = resolve(import.meta.dirname, 'commit-msg-check.ts');
const PLACEHOLDER = '@DRAGSILK_CHECKER@';
const HOME_PLACEHOLDER = '@DRAGSILK_HOME@';
/** The first line of every hook this script writes (old and new): a hook with it is ours and is replaced without --force. */
const OUR_HEADER = "# Dragsilk's commit-msg hook";

/** `text` for the inside of single quotes in sh: no character of it is special there (security review S9: one literal word). */
const inQuotes = (text: string): string => text.replaceAll("'", "'\\''");

/**
 * The hook text for an install whose checker is at `checker` and whose data home is `home` (used by the hook only when DRAGSILK_HOME is not
 * set, so a commit made in a shell without the variable still gets this installation's contract). Both go in single quotes.
 */
export function hookText(template: string, checker: string, home: string = homeOf(process.env)): string {
  return template.replace(PLACEHOLDER, () => inQuotes(checker)).replace(HOME_PLACEHOLDER, () => inQuotes(home));
}

export interface InstallResult {
  path: string;
  /** installed | unchanged: the same hook is already there | replaced-old: the old hook was there (see OLD_HOOK_MARK) and is replaced */
  status: 'installed' | 'unchanged' | 'replaced-old';
}

/**
 * The first versions of this hook ran `$root/scripts/commit-msg-check.ts`: the checker of the repository being committed in, which may be a
 * stranger's code (security review S9). That hook is ours and it is the dangerous one: it is replaced without --force.
 */
const OLD_HOOK_MARK = '$root/scripts/commit-msg-check.ts';

/** Copy the hook into `hooksDir`. Throws when a different commit-msg hook is already there and `force` is not set. */
export function installCommitMsgHook(hooksDir: string, force = false, source = SOURCE, checker = CHECKER, home: string = homeOf(process.env)): InstallResult {
  const target = join(hooksDir, 'commit-msg');
  const text = hookText(readFileSync(source, 'utf8'), checker, home);
  if (existsSync(target)) {
    if (readFileSync(target, 'utf8') === text) {
      chmodSync(target, 0o755);
      return { path: target, status: 'unchanged' };
    }
    if (readFileSync(target, 'utf8').includes(OLD_HOOK_MARK)) {
      writeFileSync(target, text);
      chmodSync(target, 0o755);
      return { path: target, status: 'replaced-old' };
    }
    if (!force && !readFileSync(target, 'utf8').startsWith(`#!/bin/sh\n${OUR_HEADER}`)) throw new Error(`${target} already holds a different commit-msg hook; look at it, then run again with --force to replace it`);
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  chmodSync(target, 0o755);
  return { path: target, status: 'installed' };
}

if (import.meta.main) {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { dir: { type: 'string' }, force: { type: 'boolean' } }, strict: true });
  try {
    // N-7: project:init's rule: the repository's OWN hooks folder; a global or system core.hooksPath is never written (every repository reads it)
    const top = values.dir ? null : execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const plan = top === null ? { dir: resolve(values.dir!), setLocal: false, note: null } : hooksPlan(top);
    const r = installCommitMsgHook(plan.dir, values.force === true);
    if (plan.setLocal && top !== null) execFileSync('git', ['-C', top, 'config', '--local', 'core.hooksPath', plan.dir], { stdio: 'ignore' });
    process.stdout.write(`commit-msg hook ${r.status === 'replaced-old' ? 'installed' : r.status}: ${r.path}\n`);
    if (plan.note) process.stdout.write(`${plan.note}\n`);
    if (r.status === 'replaced-old') process.stdout.write("replaced the old hook that ran the repository's own checker\n");
  } catch (e) {
    process.stderr.write(`hooks:install: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
