// Token shapes added in security review 2 (R3). Every key is composed at run time from pieces: no whole key is in this file (the project's own
// secrets:scan would flag it), and every key has the real shape (prefix, length, alphabet).
import { describe, expect, it } from 'vitest';
import { gateText, secretFinding } from '../src/lib/read-gate.ts';

const AN = 'Ab3Xy9Qz7K';
const HX = 'a1b2c3d4e5f60718';
const UP = 'AB3XY9QZ7K';
const URLSAFE = 'Ab3-Xy9_Qz7K';
const rep = (set: string, n: number): string => set.repeat(Math.ceil(n / set.length)).slice(0, n);
const p = (...parts: string[]): string => parts.join('');

const SECRETS: [string, string][] = [
  ['Stripe webhook', p('wh', 'sec_', rep(AN, 32))],
  ['Slack webhook url', p('https://hooks.', 'slack.com/services/T', rep(UP, 9), '/B', rep(UP, 9), '/', rep(AN, 24))],
  ['PyPI', p('py', 'pi-AgEI', rep(URLSAFE, 70))],
  ['Docker Hub', p('dckr', '_pat_', rep(URLSAFE, 27))],
  ['Sentry', p('snt', 'rys_', rep(AN, 64))],
  ['Notion secret_', p('sec', 'ret_', rep(AN, 43))],
  ['Notion ntn_', p('n', 'tn_', rep(AN, 46))],
  ['Supabase', p('sb', 'p_', rep(HX, 40))],
  ['Linear', p('lin', '_api_', rep(AN, 40))],
  ['Doppler st', p('d', 'p.st.', rep(URLSAFE, 40))],
  ['Doppler sa', p('d', 'p.sa.', rep(URLSAFE, 40))],
  ['Vault', p('h', 'vs.', rep(URLSAFE, 24))],
  ['Grafana', p('gl', 'sa_', rep(AN, 32), '_', rep(HX, 8))],
  ['Atlassian', p('ATA', 'TT3', rep(URLSAFE, 80))],
  ['Twilio', p('S', 'K', rep(HX, 32))],
  ['Mailgun', p('ke', 'y-', rep(HX, 32))],
  ['Telegram', p(rep('1234567890', 9), ':A', 'A', rep(URLSAFE, 33))],
  ['Databricks', p('da', 'pi', rep(HX, 32))],
];

describe('the secret net: shapes added in security review 2', () => {
  it.each(SECRETS)('%s is withheld, bare and after a label', (_name, key) => {
    expect(gateText(`notes\nsee ${key} ok\nmore`).finding, 'in a sentence').not.toBeNull();
    expect(gateText(`export VALUE=${key}`).finding, 'after a label').not.toBeNull();
    expect(secretFinding(key), 'bare').not.toBeNull();
  });
  it('an ordinary sentence with secret_santa and key-value is not withheld', () => {
    for (const t of [
      'we play secret_santa at the party and the key-value store is fine',
      'the whsec_ prefix, hvs. tokens, dapi keys and SK ids are named in the docs',
      'dp.st. is short; lin_api_ too; sbp_ alone; ntn_ alone; key-abc is not 32 hex',
    ]) expect(gateText(t).finding, t).toBeNull();
  });
  it('each new shape finishes a 2 MB input in under 100 ms (no catastrophic backtracking)', () => {
    const N = 2_000_000;
    const inputs = [
      p('wh', 'sec_').repeat(N / 6),
      p('wh', 'sec_', 'a'.repeat(N)),
      'hooks.slack.com/services/T'.repeat(N / 26),
      p('py', 'pi-AgEI', 'a'.repeat(N - 20), '!'),
      p('dckr', '_pat_').repeat(N / 9),
      p('sec', 'ret_', 'a'.repeat(39), '!').repeat(N / 47),
      p('d', 'p.st.').repeat(N / 6),
      p('h', 'vs.').repeat(N / 4),
      p('gl', 'sa_', 'a'.repeat(N)),
      p('ATA', 'TT3', '_'.repeat(N)),
      '1234567890'.repeat(N / 10),
      p('1234567890:A', 'A').repeat(N / 12),
      p('SK', 'a'.repeat(31), '!').repeat(N / 34),
      p('ke', 'y-', 'a'.repeat(N)),
      p('da', 'pi', 'a'.repeat(N)),
      p('lin', '_api_', 'a'.repeat(N)),
      p('sb', 'p_', 'a'.repeat(N)),
    ];
    for (const t of inputs) {
      // the best of three runs: a loaded machine can slow one run, a catastrophic pattern slows all of them by orders of magnitude
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        gateText(t);
        best = Math.min(best, performance.now() - t0);
      }
      expect(best, t.slice(0, 20)).toBeLessThan(100);
    }
  });
});
