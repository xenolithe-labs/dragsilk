// The sample project: a tiny git repository made on the fly (a few commits that name their work items, and one bug file in `.dragsilk/bugs/`), plus the
// records that go with it. Everything here is invented text: nothing of a real project. `buildSampleRepo` needs only git; the records are made by
// scripts/sample.ts through the `dragsilk` command line, like a user would.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitEnv } from '../git/env.ts';

export const SAMPLE_PROJECT = 'sample';

/** The work items of the sample, in the order they are made. `commit` is the subject of the commit that carries `Work: <slug>`. */
export const SAMPLE_WORK = [
  { slug: 'sample-cart', title: 'Sample: a shopping cart', summary: 'A small cart that adds up prices (sample data, safe to remove)', item: 'Sample: shopping cart', commit: 'feat(cart): add up the prices of the items in the cart' },
  { slug: 'sample-checkout', title: 'Sample: a checkout page', summary: 'A checkout page that asks for a name and shows the total (sample data)', item: 'Sample: checkout', commit: 'feat(checkout): show the total and ask for a name' },
] as const;

export const SAMPLE_BUG = {
  id: 'BUG-20260101-sample-cart-total-rounding',
  file: '.dragsilk/bugs/BUG-20260101-sample-cart-total-rounding.md',
  text: `---
id: BUG-20260101-sample-cart-total-rounding
title: Sample: the cart total is off by a cent for some prices
severity: unknown
status: open
kind: product
area: cart
found: 2026-01-01
source: user
---

## The problem

Three items of 0.10 add up to 0.30000000000000004 in the cart total (a sample bug: it is made up to show what a bug file looks like).

## Steps

Add three items that cost 0.10 each to the cart and read the total. The code is in \`src/cart.js\`.
`,
} as const;

export const SAMPLE_DECISION = {
  question: 'Sample: should the cart keep prices in cents?',
  summary: 'A made-up question that shows what a decision waiting for you looks like (sample data)',
  options: ['a=Yes, whole cents everywhere', 'b=No, keep decimals and round at the end'],
  rec: 'a',
} as const;

const AUTHOR = { GIT_AUTHOR_NAME: 'Sample Author', GIT_AUTHOR_EMAIL: 'sample@example.invalid', GIT_COMMITTER_NAME: 'Sample Author', GIT_COMMITTER_EMAIL: 'sample@example.invalid' };

function git(dir: string, args: string[], date?: string): string {
  const env: NodeJS.ProcessEnv = { ...gitEnv(), ...AUTHOR, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) };
  return execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** An ISO time `n` days before now: the sample's history is always recent, never "a year idle". */
const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString();

function write(dir: string, rel: string, text: string): void {
  const p = join(dir, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
}

/** Make the sample repository in `dir` (which must not exist). Returns the commit ids by work slug. */
export function buildSampleRepo(dir: string): Record<string, string[]> {
  if (existsSync(dir)) throw new Error(`${dir} already exists: remove the sample first (pnpm sample:remove)`);
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  const made: Record<string, string[]> = {};
  const commit = (slug: string, subject: string, body: string, date: string, extra = ''): void => {
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', `${subject}\n\n${body}\n\nWork: ${slug}${extra}`], date);
    (made[slug] ??= []).push(git(dir, ['rev-parse', 'HEAD']).trim());
  };
  write(dir, 'README.md', '# Sample shop\n\nA tiny made-up project so the tracker has something to show.\n');
  write(dir, 'src/cart.js', 'export const total = (prices) => prices.reduce((a, b) => a + b, 0);\n');
  commit('sample-cart', SAMPLE_WORK[0].commit, 'The first version of the cart.', daysAgo(3));
  write(dir, SAMPLE_BUG.file, SAMPLE_BUG.text);
  write(dir, 'src/checkout.js', "import { total } from './cart.js';\nexport const page = (name, prices) => `Thank you ${name}: ${total(prices)}`;\n");
  commit('sample-checkout', SAMPLE_WORK[1].commit, 'A page that shows what to pay. Also logs the rounding bug of the cart.', daysAgo(2), `\nBug: ${SAMPLE_BUG.id}`);
  write(dir, 'src/cart.js', 'export const total = (prices) => Math.round(prices.reduce((a, b) => a + b * 100, 0)) / 100;\n');
  commit('sample-cart', 'fix(cart): add up in whole cents', 'Round the sum so the total has no stray digits.', daysAgo(1), `\nBug: ${SAMPLE_BUG.id}`);
  return made;
}

/**
 * What `sample:remove` may do with the folder, decided BEFORE any record is removed so the command never ends in a failure after it changed something:
 * `absent` (nothing to do), `ours` (only the sample's own commits: delete it), or `kept` with the reason (it holds commits of someone else, or is not a repository
 * this tool made: it stays).
 */
export type SampleFolder = { kind: 'absent' } | { kind: 'ours' } | { kind: 'kept'; why: string };
export function sampleFolderVerdict(dir: string): SampleFolder {
  if (!existsSync(dir)) return { kind: 'absent' };
  try {
    const authors = git(dir, ['log', '--format=%an']).split('\n').filter((l) => l !== '');
    if (authors.some((a) => a !== 'Sample Author')) return { kind: 'kept', why: 'it holds your commits' };
    if (!existsSync(join(dir, 'README.md'))) return { kind: 'kept', why: 'it does not look like the sample project made by this tool' };
    return { kind: 'ours' };
  } catch {
    return { kind: 'kept', why: 'it is not a repository made by this tool' };
  }
}

/** Delete the sample folder (only a folder that holds our marker README, so a mistaken path deletes nothing else). */
export function removeSampleRepo(dir: string): boolean {
  if (!existsSync(dir)) return false;
  let ok = false;
  try {
    ok = git(dir, ['log', '--format=%an']).split('\n').every((l) => l === '' || l === 'Sample Author') && existsSync(join(dir, 'README.md'));
  } catch {
    ok = false;
  }
  if (!ok) throw new Error(`${dir} does not look like the sample project made by this tool: not deleted`);
  rmSync(dir, { recursive: true, force: true });
  return true;
}
