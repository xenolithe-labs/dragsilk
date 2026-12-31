// I-144 group 8: no private or product-specific text in what a person reads: the help, the doctor's words and hints, the hook's refusal,
// and the machine names of a fresh installation.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROOT } from './helpers.ts';
import { cli } from './cli-run.ts';
import { refusalText } from '../src/git/commit-message.ts';
import { DEFAULT_CONTRACT } from '../src/profile/contract.ts';
import { machinesOf } from '../src/runs/import.ts';
import type { TrackerConfig } from '../src/config.ts';

/** What must not appear: a private path or file, the product's edition word, its example ids, one tool's trailer, one installation's machine. */
const FORBIDDEN: [string, RegExp][] = [
  ['a path under design/', /\bdesign\//],
  ['FORMATS.md', /FORMATS\.md/],
  ['DESIGN-projects.md', /DESIGN-projects/],
  ['the edition word pro', /\bpro\b/],
  ['visualization.select', /visualization\.select/],
  ['0.8.0', /\b0\.8\.0\b/],
  ['story/Rust tiers', /story and Rust|story\/Rust|Rust tiers?/],
  ['Claude-Session', /Claude-Session/],
  ['the machine name lane', /\blane\b/],
];
const problems = (what: string, text: string): string[] => FORBIDDEN.filter(([, re]) => re.test(text)).map(([name]) => `${what}: ${name}`);

/** The source files whose strings the doctor, the help, the hook and `dragsilk runs` show. */
function shownSources(): string[] {
  const out = ['bin/dragsilk.ts', 'src/git/commit-message.ts', 'src/graph/runs.ts', 'src/graph/code-check.ts'];
  for (const d of ['src/graph', 'src/cli', 'src/runs']) for (const f of readdirSync(`${ROOT}/${d}`)) if (f.endsWith('.ts') && (d !== 'src/graph' || f.startsWith('doctor'))) out.push(`${d}/${f}`);
  return [...new Set(out)];
}

describe('8: nothing private or product-specific in what a person reads', () => {
  it('the help, the doctor words, the hook refusal and the default machines', async () => {
    const found: string[] = [];
    found.push(...problems('help', (await cli(['help'])).out));
    await Promise.all(['runs', 'run', 'tests'].map(async (c) => found.push(...problems(`help ${c}`, (await cli(['help', c])).out))));
    // every DOCTOR_WHY: load the modules that add to it
    for (const m of ['doctor', 'doctor-facts', 'doctor-runs', 'doctor-research', 'doctor-round5', 'doctor-features', 'doctor-run-checks', 'doctor-bugs', 'doctor-commits', 'runs', 'code-check']) await import(`../src/graph/${m}.ts`);
    const { DOCTOR_WHY, DEFAULT_WHY } = await import('../src/graph/doctor.ts');
    for (const [k, v] of Object.entries({ ...DOCTOR_WHY, default: DEFAULT_WHY })) found.push(...problems(`DOCTOR_WHY ${k}`, v));
    found.push(...problems('hook refusal', refusalText({ ok: false, problems: [{ code: 'work-missing', why: 'x' }] } as never, DEFAULT_CONTRACT)));
    expect(machinesOf({} as TrackerConfig).map((m) => m.name)).toEqual(['local']);
    expect(found).toEqual([]);
  });

  it('the strings of the doctor, the help and the runs reports in the source', () => {
    const found: string[] = [];
    for (const f of shownSources()) {
      for (const [i, line] of readFileSync(`${ROOT}/${f}`, 'utf8').split('\n').entries()) {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue; // a comment is not shown
        found.push(...problems(`${f}:${i + 1}`, line.replace(/\s\/\/ .*$/, '')));
      }
    }
    expect(found).toEqual([]);
  });
});
