// GATE_VERSION (M1 and m7 of the third review): the rules of the read gate have a version, and it is part of the registry import's key, so
// a rule change re-judges a repository whose files did not change. This test pins a hash of the CODE of the rules (the deny list, the path
// rules and the net in src/lib/read-gate.ts; the order of the steps in src/git/gated-read.ts; comments and layout are not in the hash) to
// the version, so that a rule change without a bump fails here.
//   - You changed a rule: bump GATE_VERSION in src/lib/read-gate.ts, then append the line this test prints to PINS below.
//   - The table is the history of the rules: one line per version, only ever appended. (Version 1 was pinned over fewer files in round 4: its hash is history, not reproducible.)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { GATE_VERSION } from '../src/lib/read-gate.ts';
import { GATE_PROOF_PREFIX, IMPORT_VERSION, proofOf, sourceKey } from '../src/registry/snapshot.ts';

/** version -> hash of the code of the rules at that version. */
const PINS: Record<number, string> = {
  1: 'a5a3cc14d1cb1894d8f37ac4',
  // 2: round 5 (M-B the first word decides, deny list by rule, escapes copy, judged = stored, proof with the repository's name); the pin now covers more files
  2: 'f5dd106d0bcf3ac56e434dbc',
  // 3: round 6 (N-1 the rest of the line is looked at, N-2 the word rule is for the file name only)
  3: 'fb5ee332645b45f590826edd',
  // 4: security review S4 (one shared invisible-character set also strips tag characters in clean(), cleanLine() and the context bundle)
  4: 'e39bc4a2dba88dd7d3e56ffc',
  // 5: security review S12 (token shapes: Hugging Face, Stripe test keys, SendGrid, Shopify, Google OAuth, DigitalOcean, Azure AccountKey, Discord webhook, Authorization Token/ApiKey/Digest)
  5: '67170f02a848eda035114324',
  // 6: security review 2, R1 (the invisible set comes from Unicode properties: Default_Ignorable, Cf, Cc; file names and ref names refuse it; clean() strips before it cuts)
  6: 'f7a487206afb944929378311',
  // 7: security review 2, R3 (token shapes: Stripe webhook, Slack webhook url, PyPI, Docker Hub, Sentry, Notion, Supabase, Linear, Doppler, Vault, Grafana, Atlassian, Twilio, Mailgun, Telegram, Databricks)
  7: 'c8cfa9bd21cb73c8321f437c',
};

// What decides the judged and stored text: the rules, the shown text, the gated read, the git calls that read a blob and check a path, and the README
// import (its size cap, the summary and front matter derivation, and `readResearch`, which judges what it stores). Round 5 (m-7 of the fourth review).
const FILES = ['../src/lib/read-gate.ts', '../src/lib/shown-text.ts', '../src/git/gated-read.ts', '../src/git/safe.ts', '../src/git/run.ts', '../src/registry/research.ts'];
/** Pieces of bigger files: [file, first line of the piece, how far it goes]. */
const PIECES: readonly (readonly [string, RegExp])[] = [
  ['../src/registry/snapshot.ts', /async function readResearch\([\s\S]*$/],
  ['../src/registry/snapshot.ts', /export const NOT_SHOWN = \{[\s\S]*?\} as const;/],
  ['../src/graph/research.ts', /export const README_CAP = [^;]+;/],
];
function rulesHash(): string {
  const h = createHash('sha256');
  for (const f of FILES) {
    const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
    const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true } }).outputText;
    h.update(`${f}\0${js}\0`);
  }
  for (const [f, re] of PIECES) {
    const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
    const m = re.exec(src);
    if (m === null) throw new Error(`the pin cannot find its piece of ${f}: ${re}`);
    const js = ts.transpileModule(m[0], { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true } }).outputText;
    h.update(`${f}\0${js}\0`);
  }
  return h.digest('hex').slice(0, 24);
}

describe('GATE_VERSION', () => {
  it('the hash of the rules is pinned to the version: a rule change without a bump fails', () => {
    const now = rulesHash();
    expect(Object.keys(PINS).map(Number).sort((a, b) => a - b).at(-1), 'the newest line of PINS is the current GATE_VERSION').toBe(GATE_VERSION);
    expect(now, `the rules changed: bump GATE_VERSION (now ${GATE_VERSION}) in src/lib/read-gate.ts and append  ${GATE_VERSION + 1}: '${now}',  to PINS`).toBe(PINS[GATE_VERSION]);
  });

  it('the version is part of the import key and of every proof, so a rule change reads the repository again', () => {
    expect(Number.isInteger(GATE_VERSION) && GATE_VERSION >= 1).toBe(true);
    expect(GATE_PROOF_PREFIX).toBe(`${IMPORT_VERSION}.${GATE_VERSION}.`);
    expect(proofOf('repo', 'some key')).toMatch(new RegExp(`^${IMPORT_VERSION}\\.${GATE_VERSION}\\.[0-9a-f]{16}$`));
    // a key of another gate version has another proof
    expect(proofOf('r', `v${IMPORT_VERSION}|g${GATE_VERSION}|rf=x|a`)).not.toBe(proofOf('r', `v${IMPORT_VERSION}|g${GATE_VERSION + 1}|rf=x|a`));
    expect(proofOf('web', 'k')).not.toBe(proofOf('web2', 'k')); // a renamed repository has another proof (m-5);
  });

  it('the key a repository gets holds the version', async () => {
    const { GitRepo } = await import('../src/git/run.ts');
    const repo = new GitRepo('self', fileURLToPath(new URL('..', import.meta.url)));
    const key = await sourceKey(repo, (await repo.run(['rev-parse', 'HEAD'])).trim(), 'docs/research');
    expect(key.startsWith(`v${IMPORT_VERSION}|g${GATE_VERSION}|rf=docs/research|`)).toBe(true);
  });
});
