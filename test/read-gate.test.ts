// The read gate rules (src/lib/read-gate.ts): which paths may be served, and the "looks like a secret" net. Pure, no git.
// Every "secret" below is invented text; no real credential is in this file.
import { describe, expect, it } from 'vitest';
import { deniedPath, gateText, isRegularFileMode, pathVerdict, readablePathProblem, readPolicy, researchFolderSetting, secretFinding } from '../src/lib/read-gate.ts';

const F = 'docs/research';

describe('readablePathProblem', () => {
  it('accepts a path inside the research folder', () => {
    for (const p of ['docs/research/topic/README.md', 'docs/research/topic', 'docs/research/topic/notes.txt', 'docs/research/a/b/c.markdown']) expect(readablePathProblem(p, F), p).toBeNull();
  });
  it('refuses everything outside the folder, and the folder itself, and any path when no folder is set', () => {
    for (const p of ['docker/README.md', 'docs/research', 'docs/researchx/a.md', 'docs/architecture/a.md', 'README.md', 'DOCS/research/a.md']) expect(readablePathProblem(p, F), p).not.toBeNull();
    expect(readablePathProblem('docs/research/a.md', null)).toMatch(/no research folder/);
    expect(readablePathProblem('docs/research/a.md', '')).toMatch(/no research folder/);
  });
  it('refuses .., dot and empty parts, a leading dash, a colon, control characters, a backslash, a non-NFC name', () => {
    const bad = ['docs/research/../../docker/README.md', 'docs/research/./a.md', 'docs/research//a.md', '-rf.md', '-docs/research/a.md', 'docs/research/a:b.md', 'docs/research/a\u0001.md', 'docs/research/a\\b.md', 'docs/research/café.md', '/docs/research/a.md', 'docs/research/a.md/', 'docs/research/-x.md', 'docs/research/.git/config', 'docs/research/a‮b.md'];
    for (const p of bad) expect(readablePathProblem(p, F), JSON.stringify(p)).not.toBeNull();
  });
  it('the deny list wins inside the folder, case-insensitively, at any depth', () => {
    const denied = ['docs/research/.env', 'docs/research/x/.ENV.local', 'docs/research/.secrets/a.md', 'docs/research/Secrets/a.md', 'docs/research/secrets.txt', 'docs/research/my-credentials.md', 'docs/research/Password-list.md', 'docs/research/server.PEM', 'docs/research/a.key', 'docs/research/id_rsa', 'docs/research/id_rsa.pub', 'docs/research/Docker/README.md', 'docs/research/x/deploy/a.md', 'docs/research/infra/a.md', 'docs/research/K8S/a.md', 'docs/research/terraform/a.md', 'docs/research/seed/a.md', 'docs/research/id_ed25519', 'docs/research/id_ed25519.pub', 'docs/research/x/id_ecdsa', 'docs/research/id_dsa_old', 'docs/research/a.p12', 'docs/research/a.PFX', 'docs/research/a.jks', 'docs/research/a.keystore', 'docs/research/terraform.tfstate', 'docs/research/prod.tfstate.backup', 'docs/research/kubeconfig', 'docs/research/kubeconfig-prod.yaml', 'docs/research/.docker/config.json', 'docs/research/.kube/config', 'docs/research/.aws/credentials', 'docs/research/.ssh/known_hosts', 'docs/research/.gnupg/a', 'docs/research/.secrets.md', 'docs/research/x/.secrets.old'];
    for (const p of denied) {
      expect(deniedPath(p), p).not.toBeNull();
      expect(readablePathProblem(p, F), p).not.toBeNull();
    }
    expect(deniedPath('docs/research/seeding-notes/README.md')).toBeNull();
    expect(deniedPath('docs/research/dockerfile-notes/README.md')).toBeNull();
  });
  it('round 3: variable, state, environment, service account, client secret, package index, S3, MySQL, docker and KeePass files are denied', () => {
    const denied = ['docs/research/x/prod.tfvars', 'docs/research/x/prod.auto.tfvars.json', 'docs/research/x/terraform.tfstate.d/a', 'docs/research/x/app.env', 'docs/research/x/LOCAL.ENV', 'docs/research/x/service-account.json', 'docs/research/x/service-account-prod.json', 'docs/research/x/service_account_key.json', 'docs/research/x/client_secret.json', 'docs/research/x/client_secret_1234.apps.json', 'docs/research/x/client-secret-web.json', 'docs/research/x/.pypirc', 'docs/research/x/.s3cfg', 'docs/research/x/.my.cnf', 'docs/research/x/.dockercfg', 'docs/research/x/vault.kdbx', 'docs/research/x/Team.KDBX'];
    for (const p of denied) {
      expect(deniedPath(p), p).not.toBeNull();
      expect(readablePathProblem(p, F), p).not.toBeNull();
    }
    // near misses: ordinary names stay readable
    const fine = ['docs/research/environment/README.md', 'docs/research/env-vars.md', 'docs/research/x/service-accounts.md', 'docs/research/x/service-account-design.md', 'docs/research/x/client-secrets-rotation.md', 'docs/research/x/tfvars-notes.md', 'docs/research/x/my.cnf.md', 'docs/research/x/kdbx-format.md', 'docs/research/x/pypirc-notes.md'];
    for (const p of fine) expect(deniedPath(p), p).toBeNull();
  });
  it('round 3: two topic names the list hid are readable (exact folder names only); everything doubtful stays denied', () => {
    // an ordinary docs path that was hidden
    for (const p of ['docs/research/password-managers/README.md', 'docs/research/password-managers', 'docs/research/credential-storage/README.md', 'docs/research/credential-storage/notes.md', 'docs/research/Password-Managers/README.md']) {
      expect(deniedPath(p), p).toBeNull();
      expect(readablePathProblem(p, F), p).toBeNull();
    }
    // no secret-bearing path is opened: only the exact part is let through, and every other part is still checked
    const still = ['docs/research/password-managers/passwords.txt', 'docs/research/password-managers/.env', 'docs/research/password-managers/export.kdbx', 'docs/research/credential-storage/credentials.json', 'docs/research/credential-storage/secrets/a.md', 'docs/research/credential-storage/id_rsa', 'docs/research/password-managers.md', 'docs/research/password-managers-export/a.md', 'docs/research/credential-storage.json', 'docs/research/my-password-managers/a.md',
      // kept denied on purpose (when in doubt, withhold): a 1Password folder may hold an export or an emergency kit, an example environment file often holds real values
      'docs/research/1password/README.md', 'docs/research/1password-cli/README.md', 'docs/research/1password-emergency-kit.md', 'docs/research/x/.env.example', 'docs/research/x/.env.sample', 'docs/research/credentialing/README.md', 'docs/research/passwords/README.md', 'docs/research/credentials/README.md', 'docs/research/passwordless/README.md'];
    for (const p of still) expect(deniedPath(p), p).not.toBeNull();
  });
  it('a denied name has its own reason, not "outside the research folder"', () => {
    const policy = readPolicy(F, 1000);
    const denied = pathVerdict('docs/research/docker/README.md', policy);
    expect(denied).toMatchObject({ ok: false, kind: 'denied', text: expect.stringContaining('the name is on the deny list') });
    expect(JSON.stringify(denied)).not.toMatch(/outside/);
    expect(pathVerdict('docker/README.md', policy)).toMatchObject({ ok: false, kind: 'outside', text: expect.stringContaining('outside the research folder') });
    expect(pathVerdict('docs/research/a:b.md', policy)).toMatchObject({ ok: false, kind: 'invalid' });
    expect(pathVerdict('docs/research/topic/README.md', policy)).toEqual({ ok: true });
    // the documents feature passes its own folder and its own deny rule
    const mine = readPolicy('docs/guide', 1000, (p) => (p.includes('draft') ? 'is a draft' : null));
    expect(pathVerdict('docs/guide/draft/a.md', mine)).toMatchObject({ ok: false, kind: 'denied' });
    expect(pathVerdict('docs/guide/ok/a.md', mine)).toEqual({ ok: true });
    expect(pathVerdict('docs/guide/docker/a.md', mine)).toEqual({ ok: true }); // its list, not the research one
  });
  it('the research folder setting: a plain relative folder, or empty (no readable research)', () => {
    expect(researchFolderSetting('docs/research')).toBe('docs/research');
    expect(researchFolderSetting('docs/research/')).toBe('docs/research');
    expect(researchFolderSetting('')).toBe('');
    for (const bad of ['/etc', '../x', 'docs/../x', 'docs//x', 'a b', 'docs/.git', '-x', 'docs/-x', 'a:b']) expect(researchFolderSetting(bad), bad).toBeNull();
    expect(readablePathProblem('docs/research/a.md', '')).toMatch(/no research folder/);
  });
  it('only regular files: 100644 and 100755', () => {
    expect(isRegularFileMode('100644')).toBe(true);
    expect(isRegularFileMode('100755')).toBe(true);
    for (const m of ['120000', '160000', '040000', '100664']) expect(isRegularFileMode(m), m).toBe(false);
  });
});

describe('secretFinding', () => {
  const hit = (t: string): string | null => secretFinding(t)?.rule ?? null;
  it('hits a private key header', () => {
    expect(hit('x\n-----BEGIN RSA PRIVATE KEY-----\nabc\n')).toBe('private-key');
    expect(hit('-----BEGIN OPENSSH PRIVATE KEY-----')).toBe('private-key');
    expect(hit('-----BEGIN PGP PRIVATE KEY BLOCK-----')).toBe('private-key');
  });
  it('hits a label with a value after : = a table cell, "is", an arrow, a flag', () => {
    for (const t of ['password: hunter22', 'PASSWORD=hunter22', 'db_password = "hunter22"', '| Password | hunter22 |', 'The password is hunter22', '**Password**: hunter22', '"password": "hunter22"', 'api_key: abcd1234efgh', 'API key is abcd-1234', 'secret => hunter22', 'NEO4J_AUTH=neo4j/hunter22', 'run it with --password hunter22', 'token = abcdefgh12', 'passphrase: correct-horse']) {
      expect(hit(t), t).toBe('labelled-value');
    }
  });
  it('does not hit placeholders, prose, short values and counts', () => {
    for (const t of ['password: <your password>', 'password: ${DB_PASSWORD}', 'password: $PASSWORD', 'password: changeme', 'password: ******', 'password: xxxxxxxx', 'The password is stored in the keychain', 'password: abc', 'max_tokens: 100000', 'Use a token to sign in.', 'tokens are cheap', 'the secret to speed is caching', 'password: required', 'Password policy', '| Password | [REDACTED] |', '--password <value>']) {
      expect(hit(t), t).toBeNull();
    }
  });
  it('hits token shapes and a URL with credentials', () => {
    expect(hit(`see ghp_${'a'.repeat(36)} here`)).toBe('token-shape');
    expect(hit(`key AKIA${'A'.repeat(16)}`)).toBe('token-shape');
    expect(hit(`sk-${'b'.repeat(30)}`)).toBe('token-shape');
    expect(hit('postgres://admin:hunter22@db.example.invalid/x')).toBe('url-credentials');
    expect(hit('https://example.com/docs/page')).toBeNull();
  });
  it('a NUL byte is a finding; ordinary prose is not', () => {
    expect(hit('a\u0000b')).toBe('binary');
    expect(hit('# Title\n\nSome research. Tokens and passwords are discussed in general terms.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n')).toBeNull();
  });
  it('reports the line, never the value', () => {
    const f = secretFinding('one\ntwo\npassword: hunter22\n');
    expect(f).toEqual({ rule: 'labelled-value', line: 3 });
    expect(JSON.stringify(f)).not.toContain('hunter22');
  });
});

const PW = 'hunter22-invented'; // an invented value

describe('secretFinding: the whole text is read (M2 of the review)', () => {
  const rule = (t: string): string | null => secretFinding(t)?.rule ?? null;
  it('a CR-only file is many lines, not one: the secret at the end is found, on the right line', () => {
    const text = `${'lorem ipsum\r'.repeat(300)}password: ${PW}\r`;
    expect(secretFinding(text)).toEqual({ rule: 'labelled-value', line: 301 });
  });
  it('every line break counts: CRLF is one, and LF, CR, VT, FF, U+2028 and U+2029 each end a line', () => {
    expect(secretFinding(`a\r\nb\r\npassword: ${PW}`)?.line).toBe(3);
    for (const [name, br] of [['LF', '\n'], ['CR', '\r'], ['VT', '\v'], ['FF', '\f'], ['U+2028', ' '], ['U+2029', ' ']] as const) {
      expect(secretFinding(`one${br}two${br}password: ${PW}`), name).toEqual({ rule: 'labelled-value', line: 3 });
      // the value on the line after the label (the break must end the label's line)
      expect(rule(`## Password${br}${br}${PW}`), `${name} next line`).toBe('next-line-value');
    }
  });
  it('a password at character 2,200 of one line, and at character 200,000, is found (no cut)', () => {
    expect(rule(`${'word '.repeat(440)}The password is ${PW}.`)).toBe('labelled-value');
    expect(rule(`${'x'.repeat(2150)} password: ${PW}`)).toBe('labelled-value');
    expect(rule(`${'lorem ipsum '.repeat(16_000)}password: ${PW}`)).toBe('labelled-value');
    expect(rule(`${'a '.repeat(100_000)}ghp_${'a'.repeat(36)}`)).toBe('token-shape');
    expect(rule(`${'a '.repeat(100_000)}-----BEGIN RSA PRIVATE KEY-----`)).toBe('private-key');
    expect(rule(`${'a '.repeat(100_000)}postgres://admin:${PW}@db.example.invalid/x`)).toBe('url-credentials');
  });
  it('U+2028 and U+2029 inside a long run of text still end the line for the value look-ahead', () => {
    expect(rule(`${'x'.repeat(2100)} password: ${PW}`)).toBe('labelled-value');
    expect(rule(`${'x'.repeat(2100)} token = ${PW}`)).toBe('labelled-value');
  });
  it('the first hit wins by position, whatever the rule', () => {
    expect(secretFinding(`a\nexport DB_PASS=${PW}\nb\npassword: ${PW}`)).toEqual({ rule: 'export-value', line: 2 });
  });
});

/** Each row: the text, and the rule that must fire (null = no finding). A change of the net shows as a diff of this table. */
const FALSE_NEGATIVES_NAMED_BY_THE_REVIEW: [string, string, string][] = [
  ['table header row, value in the next row', `| user | password |\n|---|---|\n| neo4j | ${PW} |\n`, 'table-cell'],
  ['table header with alignment colons, value in the second column of a later row', `| Name | Password |\n|:--|--:|\n| a | b-1 |\n| neo4j | ${PW} |\n`, 'table-cell'],
  ['bearer header', 'Authorization: Bearer abcd1234efgh5678ijkl9012', 'bearer-header'],
  ['bearer in a curl line', 'curl -H "Authorization: Bearer abcd1234efgh5678ijkl9012" https://example.invalid/', 'bearer-header'],
  ['export with a pass name', `export DB_PASS=${PW}`, 'export-value'],
  ['export with a quoted token name', `export MY_TOKEN="${PW}"`, 'export-value'],
  ['export with a secret name', `  export APP_SECRET=${PW}`, 'export-value'],
  ['-p value after cypher-shell', `cypher-shell -u neo4j -p ${PW}`, 'cli-password-flag'],
  ['-pvalue after mysql', `mysql -u root -p${PW} mydb`, 'cli-password-flag'],
  ['-p value after mongosh', `mongosh --host x -p ${PW}`, 'cli-password-flag'],
  ['value on the line after its label', `Password:\n${PW}\n`, 'next-line-value'],
  ['a heading, a blank line and a code block', `## Password\n\n\`\`\`\n${PW}\n\`\`\`\n`, 'next-line-value'],
  ['YAML value on the next line', `password:\n  ${PW}\n`, 'next-line-value'],
  ['a value that starts with $', 'password: $kJ9x!2Lm', 'labelled-value'],
  ['a value that starts with %', 'password: %kJ9x!2Lm', 'labelled-value'],
  ['a value that starts with {', 'password: {kJ9x!2Lm', 'labelled-value'],
  ['a value that starts with [', 'password: [kJ9x!2Lm', 'labelled-value'],
  ['a value that starts with <', 'password: <kJ9x!2Lm', 'labelled-value'],
  ['a value that starts with a placeholder word but is not one', 'password: env-kJ9x!2Lm', 'labelled-value'],
  ['a value that starts with another placeholder word', 'password: never-kJ9x!2L', 'labelled-value'],
  ['a plain word passphrase after a colon', 'passphrase: correct-horse', 'labelled-value'],
];

const FALSE_POSITIVES_NAMED_BY_THE_REVIEW: [string, string][] = [
  ['table of token counts', '| Model | input tokens | output tokens |\n|---|---|---|\n| a | 120000 | 340000 |\n'],
  ['table header, a cell of words', '| input tokens | output tokens |'],
  ['table with a label and a words cell', '| tokens | context window |'],
  ['a table of names that holds words', '| token-bucket | rate-limiter |'],
  ['a Rust field type', 'token: Option<String>'],
  ['a Rust field type with a comma', 'api_key: Option<String>,'],
  ['a wrapped type', 'password: Secret<String>,'],
  ['a prose phrase after a colon', 'secret: the-agent-must-not-see-it'],
  ['a word that contains a label', 'passwordless: WebAuthn-passkeys'],
  ['a call', 'password=getpass()'],
  ['a method call with arguments', 'secret_key = keyring.get_password("acme", "neo4j")'],
  ['a constructor path', 'let secret = KeyringEntry::new(service, user)?;'],
  ['a list built from a call', 'tokens = list(tokenize(text))'],
  ['a phrase with a stop word and a digit', 'Token: refresh-on-401 strategy'],
  ['credentials described in prose', 'We store credentials: encrypted-at-rest in the keychain'],
  ['a sentence with "is"', 'A token is short-lived by design'],
  ['a reference to a store', '  "secret": "keychain:acme/neo4j"'],
  ['a placeholder variable', 'password: ${DB_PASSWORD}'],
  ['an environment variable', 'password: $DB_PASSWORD'],
  ['a placeholder in angle brackets', 'password: <your password>'],
  ['a redaction', '| Password | [REDACTED] |'],
  ['a template', 'token: ${{ secrets.GITHUB_TOKEN }}'],
  ['a command substitution', 'export DB_PASS="$(pass show db)"'],
  ['a count', 'max_tokens: 100000'],
];

describe('secretFinding: the false negatives the review named are now hits, the false positives are not (side by side)', () => {
  for (const [name, text, rule] of FALSE_NEGATIVES_NAMED_BY_THE_REVIEW) {
    it(`hit: ${name}`, () => {
      const f = secretFinding(text);
      expect(f?.rule, text).toBe(rule);
      expect(JSON.stringify(f)).not.toContain('invented');
    });
  }
  for (const [name, text] of FALSE_POSITIVES_NAMED_BY_THE_REVIEW) {
    it(`no hit: ${name}`, () => {
      expect(secretFinding(text), text).toBeNull();
    });
  }
  it('the placeholder test is a whole-value test, never a prefix test', () => {
    for (const ok of ['$PASSWORD', '${DB_PASSWORD}', '$(pass show x)', '%PASSWORD%', '{{ secret }}', '{password}', '[REDACTED]', '<your password>', '<value>', '***', 'xxxxxxxx', '...', 'changeme', 'your-password', 'my_secret', 'keychain-item']) {
      expect(secretFinding(`password: ${ok}`), ok).toBeNull();
    }
    for (const hit of ['$kJ9x!2Lm', '%kJ9x!2Lm', '{kJ9x!2Lm', '[kJ9x!2Lm', '<kJ9x!2Lm', '.kJ9x!2Lm', '***kJ9x!2Lm', 'xxxkJ9x!2Lm', 'your-kJ9x!2Lm', 'env-kJ9x!2Lm', 'never-kJ9x!2L', 'example-kJ9x!2L', '$HOME/kJ9x!2Lm']) {
      expect(secretFinding(`password: ${hit}`), hit).not.toBeNull();
    }
  });
});

describe('secretFinding: what is still missed or still fires (documented in the module comment)', () => {
  it('still misses, on purpose or by size', () => {
    for (const t of ['Passwort: hunter22-invented', 'contraseña: hunter22-invented', 'pin: 48392017', 'neo4j / hunter22-invented', 'the password was hunter22-invented', 'password hunter22-invented', 'password for neo4j: hunter22-invented', 'password - hunter22-invented', 'password: |\n  hunter22-invented', 'password: abc12', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIInventedKeyBodyInventedKeyBodyInventedKey', 'Authorization: Bearer abcdefghijklmnopqrstuvwx', 'pass\u200bword: hunter22-invented', 'pa**ss**word: hunter22-invented', 'password\uff1a hunter22-invented', 'machine h login a password\thunter22-invented', 'pass: correcthorse', 'pw:\n  hunter22-invented', 'aHVudGVyMjItaW52ZW50ZWQ=', '68756e74657232322d696e76656e746564']) {
      expect(secretFinding(t), t).toBeNull();
    }
  });
  it('still fires on a heading with a one-word value that has a digit, and on a protocol example', () => {
    expect(secretFinding('## Token\n\nrefresh2')).not.toBeNull();
    expect(secretFinding('token: Bearer abcd1234efgh5678ijkl9012')).not.toBeNull();
  });
});

// F6 of the second review: no bound in milliseconds that a loaded machine can break. Each hostile shape is built at two sizes, 128 KB and
// 512 KB (four times as long). Linear work takes about 4 times as long, quadratic work 16 times: the test demands under 8 times (or under
// 100 ms outright, so that a shape that costs a millisecond cannot fail on timer noise). The quadratic JWT shape of the first version
// (158 ms for 256 KB, so about 40 ms and 630 ms here) fails both.
// m2 of the third review: the gate judges the text the page draws, its NFKC form and its character-reference-decoded form (`gateText`), so the
// shapes that make those copies large or many are timed too: an NFKC expansion (U+FDFA is 18 characters), a reference on every word, invisible
// characters in every word, and labels in the folded copies.
describe('gateText: the extra copies cost linear time as well', () => {
  let N = 128 * 1024;
  const rep = (s: string): string => s.repeat(Math.ceil(N / s.length)).slice(0, N);
  const shapes = (): Record<string, string> => ({
    'NFKC expansion: U+FDFA repeated': rep('\ufdfa'),
    'NFKC expansion with a label on every line': rep('password \ufdfa\n'),
    'fullwidth labels': rep('\uff50\uff41\uff53\uff53\uff57\uff4f\uff52\uff44\uff1a '),
    'fullwidth label, no-break values': rep('password:\u00a0\u00a0\u00a0a '),
    'references: &#58; repeated': rep('&#58;'),
    'references: &colon; and a label': rep('password&colon; '),
    'references: an almost-reference': rep('&#5'),
    'references: &amp; between words': rep('a &amp; b '),
    'references: a very long name': rep(`&${'a'.repeat(30)};`),
    'invisible characters in every word': rep('pa\u200bss\u00adwo\u0001rd '),
    'invisible characters only': rep('\u200b\u200c\u200d\u2060\ufeff'),
    'a label split by invisible characters, on every line': rep('pass\u200bword\n'),
    'tag characters': rep('\u{e0041}\u{e0042}'),
  });
  const SMALL = shapes();
  N = 512 * 1024;
  const LARGE = shapes();
  const best = (text: string): number => {
    gateText(text);
    let min = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      gateText(text);
      min = Math.min(min, performance.now() - t0);
    }
    return min;
  };
  for (const name of Object.keys(SMALL)) {
    it(name, () => {
      const t1 = best(SMALL[name]!);
      const t4 = best(LARGE[name]!);
      expect(LARGE[name]!.length).toBeGreaterThanOrEqual(3.9 * SMALL[name]!.length);
      expect(t4, `${t1.toFixed(2)} ms for ${SMALL[name]!.length} characters, ${t4.toFixed(2)} ms for ${LARGE[name]!.length}`).toBeLessThan(Math.max(250, 8 * t1));
    });
  }
});

describe('secretFinding: hostile input costs linear time (four times the text, under eight times the time)', () => {
  let N = 128 * 1024;
  const rep = (s: string): string => s.repeat(Math.ceil(N / s.length)).slice(0, N);
  /** One input built against each rule or alternative (a start that is almost a match, repeated as densely as it can be). */
  const hostile = (): Record<string, string> => ({
    'private-key: BEGIN repeated': rep('-----BEGIN '),
    'private-key: long label run': rep(`-----BEGIN ${'A '.repeat(40)}`),
    'token sk-': rep('-sk-aaaaaaaaaaaaaaaaaaa'),
    'token sk_live_': rep('sk_live_aaaaaaaaaaaaaaa'),
    'token rk_live_': rep('rk_live_aaaaaaaaaaaaaaa'),
    'token ghp_': rep(`ghp_${'a'.repeat(28)} `),
    'token github_pat_': rep(`github_pat_${'a'.repeat(39)} `),
    'token xox': rep('xoxb-aaaaaaaaa '),
    'token AKIA': rep(`AKIA${'A'.repeat(15)} `),
    'token ASIA': rep(`ASIA${'A'.repeat(15)} `),
    'token AIza': rep(`AIza${'a'.repeat(34)} `),
    'token glpat-': rep('glpat-aaaaaaaaaaaaaaaaaaa '),
    'token npm_': rep(`npm_${'a'.repeat(35)} `),
    'token JWT: -eyJ repeated (the quadratic one)': rep('-eyJ'),
    'token JWT: -eyJ in lines of 1,999 characters (the review\'s shape)': rep(`${'-eyJ'.repeat(499)}-\n`),
    'token JWT: -eyJ run closed by one dot': `${rep('-eyJ')}.`,
    'token JWT: .eyJ repeated': rep('.eyJ'),
    'token JWT: eyJ glued': `${rep('eyJ')}.eyJ`,
    'token JWT: parts one short': rep('eyJaaaaaaaaaaaaa.eyJaaaaaaaaaa.aaaaaaaaa '),
    'url-credentials: ://a: repeated': rep('://a:'),
    'url-credentials: long password part': rep(`://a:${'b'.repeat(200)}`),
    'url-credentials: long user part': rep(`://${'a'.repeat(64)}:bbbb`),
    'labelled: label repeated': rep('password'),
    'labelled: label and colon': rep('password:a '),
    'labelled: a placeholder value': rep('password: ${A} '),
    'labelled: a call value that holds more labels': rep('token:a(token:a(token:a(token:a(token:a('),
    'labelled: a label on every line': rep('password\n'),
    'labelled: a label then a code fence, on every line': rep('password\n```\n'),
    'labelled: table cells': rep('|password|'),
    'labelled: is': rep('secret is '),
    'labelled: label and 16 blanks': rep(`token${' '.repeat(16)}`),
    'labelled: label and a space': rep('token '),
    'labelled: CRLF lines': rep('password\r\n'),
    'table: header on every other line': rep('| token | password |\n|---|---|\n| a | b |\n'),
    'table: one header, 500 rows and more': `| token |\n|---|\n${rep('| 123456 |\n')}`,
    'table: a header of 40,000 cells': `|${rep('token|')}\n|---|\n| a |\n`,
    'table: a row of 256 KB': `| password |\n|---|\n|${rep('a b ')}\n`,
    'table: half blanks, then labels on the same line': `${' '.repeat(N / 2)}${'token '.repeat(N / 12)}`,
    'table: labels on a header line, then one long line': `|${'token '.repeat(N / 24)}\n${'a'.repeat((N * 3) / 4)}`,
    'next line: label-only lines before long lines': `${'password\n'.repeat(40)}${'a'.repeat(N)}`,
    'bearer: 19 characters': rep(`bearer ${'a'.repeat(19)} `),
    'bearer: a placeholder token': rep('Bearer aaaaaaaaaaaaaaaaaaaa '),
    'bearer: one run of 256 KB': `bearer ${rep('a')}`,
    'export: a name that does not count': rep('export A_PASS=aaa '),
    'export: a placeholder value': rep('export X_TOKEN=$A '),
    'cli flag: command repeated': rep('mysql '),
    'cli flag: -p and a port': rep('mysql -p 5432 '),
    'cli flag: 16 words after the command': rep(`mysql ${'a '.repeat(16)}`),
    'binary-free text: only line breaks': '\n'.repeat(N),
    'only blanks': ' '.repeat(N),
    'ordinary words on one line': rep('lorem ipsum dolor '),
    // round 3: the new rules and the longer value look-ahead
    'short label: pass and a colon': rep('pass:a '),
    'short label: NAME_PASS= and a placeholder': rep('DB_PASS=$A '),
    'short label: auth and 64 blanks': rep(`auth:${' '.repeat(64)}`),
    'labelled: a value of 72 characters with no end': rep(`password:${'a('.repeat(40)} `),
    'labelled: an open quote on every label': rep('password:"a '),
    'labelled: a qualifier that never closes': rep('password (aaaaaaaaaaaaaaaaaaaaaaaa'),
    'labelled: a type that never closes': rep('token:Ab<Cd '),
    'basic: header and a short value': rep('Authorization: Basic abc '),
    'basic: header and blanks': rep('auth: basic        '),
    'cookie: header with no pair': rep('cookie:'),
    'cookie: header with 8 short pairs': rep('Cookie: a=b; c=d; e=f; g=h; i=j; k=l; m=n; o=p; '),
    'cookie: set-cookie repeated': rep('set-cookie: '),
    'cli flag: curl repeated': rep('curl '),
    'cli flag: curl -u and a placeholder': rep('curl -u a:$B '),
    'url-credentials: an empty user': rep('://:ab'),
    'table: rows with more cells than the header': `| password |\n|---|\n${rep('| a | b | c | d | e |\n')}`,
    'standalone: 190-letter words under a label': rep(`password\n${'q'.repeat(190)}\n`),
  });
  const SMALL = hostile();
  N = 512 * 1024;
  const LARGE = hostile();
  const best = (text: string): number => {
    secretFinding(text); // warm up
    let min = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      secretFinding(text);
      min = Math.min(min, performance.now() - t0);
    }
    return min;
  };
  const linear = (small: string, large: string): void => {
    expect(small.length).toBeGreaterThanOrEqual(100_000);
    expect(large.length).toBeGreaterThanOrEqual(3.9 * small.length);
    const t1 = best(small);
    const t4 = best(large);
    expect(t4, `${t1.toFixed(2)} ms for ${small.length} characters, ${t4.toFixed(2)} ms for ${large.length}`).toBeLessThan(Math.max(100, 8 * t1));
  };
  for (const name of Object.keys(SMALL)) it(name, () => linear(SMALL[name]!, LARGE[name]!));
  it('a file of two-character lines, and one line of labels', () => {
    linear('a\n'.repeat(64_000), 'a\n'.repeat(256_000));
    linear('tokentokentoken'.repeat(8_750), 'tokentokentoken'.repeat(35_000));
  });
  it('the check can fail: work that grows with the square of the length is caught', () => {
    const quadratic = (text: string): number => {
      let n = 0;
      for (let i = 0; i < text.length; i += 64) for (let j = 0; j < i; j += 64) n += text.charCodeAt(j) & 1;
      return n;
    };
    const time = (text: string): number => {
      const t0 = performance.now();
      quadratic(text);
      return performance.now() - t0;
    };
    const t1 = time('a'.repeat(128 * 1024 * 16));
    const t4 = time('a'.repeat(512 * 1024 * 16));
    expect(t4).toBeGreaterThan(Math.max(100, 8 * t1));
  });
});

// ── round 3 (second review) ──

/** A seeded generator (mulberry32): the same passwords in every run, so a miss rate is a number that can be compared. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const PRINTABLE = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('');
const FORMS: Record<string, (p: string) => string> = {
  'password: P': (p) => `password: ${p}`,
  'Password: `P`': (p) => `Password: \`${p}\``,
  'password = "P"': (p) => `password = "${p}"`,
  'export DB_PASSWORD=P': (p) => `export DB_PASSWORD=${p}`,
  'NEO4J_PASSWORD=P cmd': (p) => `NEO4J_PASSWORD=${p} docker compose up`,
  'DB_PASS=P': (p) => `DB_PASS=${p}`,
  'table row': (p) => `| user | password |\n|---|---|\n| neo4j | ${p} |`,
  '-p P': (p) => `cypher-shell -u neo4j -p ${p}`,
  'next line': (p) => `## Password\n${p}`,
};
const INLINE = ['password: P', 'Password: `P`', 'password = "P"', 'export DB_PASSWORD=P', 'NEO4J_PASSWORD=P cmd', 'DB_PASS=P'];
function missRate(alphabet: string, length: number, form: (p: string) => string, n = 2000): number {
  const rnd = seeded(20261229);
  let miss = 0;
  for (let i = 0; i < n; i++) {
    let p = '';
    for (let k = 0; k < length; k++) p += alphabet[Math.floor(rnd() * alphabet.length)];
    if (secretFinding(form(p)) === null) miss++;
  }
  return (100 * miss) / n;
}

describe('secretFinding: generated passwords after a label (F2 of the second review): the value runs to a blank, not to | " \' ` , ; )', () => {
  it('a value with one of | " \' ` , ; ) in its first six characters is a hit', () => {
    for (const v of ['ab|cdefgh12', 'a"bcdefgh12', "ab'cdefgh12", 'abc`defgh12', 'a,bcdefgh12', 'ab;cdefgh12', 'a)bcdefgh12', '|"\'`,;)x9Kq']) {
      for (const [name, form] of Object.entries(FORMS).filter(([n]) => INLINE.includes(n) && !n.includes('`P`') && !n.includes('"P"'))) expect(secretFinding(form(v)), `${name} with ${v}`).not.toBeNull();
    }
    expect(secretFinding('password = "a"b,c;d)e1"')?.rule).toBe('labelled-value'); // quoted, with the quote inside
    expect(secretFinding('Password: `a`b|c1234`')?.rule).toBe('labelled-value');
  });
  for (const [alphabet, name, length] of [[PRINTABLE, 'all 94 printable', 16], [PRINTABLE, 'all 94 printable', 24], [PRINTABLE, 'all 94 printable', 10]] as const) {
    it(`${name}, ${length} characters: every inline form misses at most 2 %, the table, -p and next-line forms at most 6 %`, () => {
      for (const [form, f] of Object.entries(FORMS)) expect(missRate(alphabet, length, f), `${form}`).toBeLessThanOrEqual(INLINE.includes(form) ? 2 : 6);
    });
  }
  it('letters and digits: inline forms miss nothing at 16 and at 8 characters; table, -p and next-line miss at most 1 % at 16 and 4 % at 8', () => {
    for (const [form, f] of Object.entries(FORMS)) {
      expect(missRate(ALNUM, 16, f), `16: ${form}`).toBeLessThanOrEqual(INLINE.includes(form) ? 0 : 1);
      expect(missRate(ALNUM, 8, f), `8: ${form}`).toBeLessThanOrEqual(INLINE.includes(form) ? 0 : 4);
    }
  });
  it('the whole value is tested, so a placeholder with closing punctuation or markup is still a placeholder', () => {
    for (const t of ['password: changeme,', 'password: "changeme"', 'password: `$PASSWORD`.', '(password: <your password>)', 'password: **required**', 'password: "${DB_PASSWORD}",', "password: '<redacted>';", 'password: none.', 'token: [docs](https://example.invalid/tokens)', 'password: ------', 'tokens: "a","b","c"', '{"token":"abc","n":"defghijk"}']) expect(secretFinding(t), t).toBeNull();
  });
  it('words that are not generated stay prose in a table column, under a label and after -p', () => {
    const words = ['kubectl', 'WebAuthn', 'PostgreSQL', 'refreshToken', 'accessToken', 'getPassword', 'keychain-item', 'rate-limiter', 'session-cookie', 'DATABASE_URL', 'strncpy', 'stdlib', 'kwargs', 'bcrypt', 'scrypt', 'argon', 'rotated', 'encrypted', 'optional', 'Required', 'mydatabase', 'production', 'client->server', '~/.config/app', '/oauth/{provider}', 'JWT-based', 'GraphQL', 'TypeScript', 'JavaScript', 'OAuth-PKCE', 'short-lived', 'long-lived', 'userName', 'getUserName', 'acme-app', 'localhost'];
    for (const w of words) {
      expect(secretFinding(`| name | token |\n|---|---|\n| a | ${w} |`), `table: ${w}`).toBeNull();
      expect(secretFinding(`## Password\n\n${w}\n`), `next line: ${w}`).toBeNull();
      expect(secretFinding(`mysql -u root -p ${w}`), `-p: ${w}`).toBeNull();
    }
    // and letters that do look generated are values there
    for (const v of ['kQzPmWxa', 'xqzvkjwp', 'HgTkWqZp', 'zQxJvKwPbN']) {
      expect(secretFinding(`| name | password |\n|---|---|\n| a | ${v} |`)?.rule, v).toBe('table-cell');
      expect(secretFinding(`## Password\n\n${v}\n`)?.rule, v).toBe('next-line-value');
      expect(secretFinding(`cypher-shell -u neo4j -p ${v}`)?.rule, v).toBe('cli-password-flag');
    }
    expect(secretFinding('mysql -uroot -pcorrecthorse mydb')?.rule).toBe('cli-password-flag'); // glued to the flag: a password
    expect(secretFinding('| user | password |\n|---|---|\n| neo4j | ab|cd1234xy |')?.rule).toBe('table-cell'); // a | inside the value
  });
});

/** Each row: what it is, a text that must hit with its rule, and near misses that must not fire. */
const ROUND3: [string, string, string, string[]][] = [
  ['label pass', `pass: ${PW}`, 'labelled-value', ['pass the value to the next step', 'Pass: yes', 'pass: 12/14 checks', 'all tests pass: see the log', 'bypass: enabled-1', 'compass: north-east-2', 'passes: 14-of-14', 'pass: <password>', 'pass: $DB_PASS', 'pass: correcthorse']],
  ['label pw', `pw: ${PW}`, 'labelled-value', ['pw: <pw>', 'pw is short for password', 'the pw policy', 'kpw: abcd1234efgh', 'pw: /run/secrets/db1']],
  ['label pwd', `pwd: ${PW}`, 'labelled-value', ['pwd prints the folder', 'pwd: changeme']],
  ['label auth', `auth: neo4j/${PW}`, 'labelled-value', ['auth: oauth2-pkce', 'Auth: OAuth2 with PKCE', 'auth: none', 'auth is required for every call', 'auth: session-cookie', 'OAuth: PKCE-flow1', 'auth: jwt-rs256', 'auth: basic', 'author: jane-doe-42', 'authority: issuer-9000', 'auth == expected1', 'auth: https://auth0.example.invalid/x1', 'AUTH=enabled']],
  ['JSON pass', `{"pass":"${PW}"}`, 'labelled-value', ['{"pass":true}', '{"passed":"hunter22-x"}']],
  ['JSON pw', `{"pw":"${PW}"}`, 'labelled-value', ['{"pw":null}', '{"pw":"<pw>"}']],
  ['JSON auth', `"auth": "${PW}"`, 'labelled-value', ['"auth": "oauth2"', '"auth": "bearer"']],
  ['NAME_PASS=value', `DB_PASS=${PW}`, 'labelled-value', ['DB_PASS=$DB_PASS', 'DB_PASS=', 'DB_PASS=changeme', 'BYPASS=enabled-12', 'DB_PASS=/run/secrets/db', 'PASSED=14-of-14-x', 'COMPASS=north-east-2']],
  ['NAME_PASS=word', 'DB_PASS=correcthorse', 'labelled-value', ['DB_PASS = correcthorse']],
  ['-e NAME_PASS=value', `docker run -e DB_PASS=${PW} image`, 'labelled-value', ['docker run -e DB_PASS image', 'docker run -e DB_PASS=${DB_PASS} image']],
  ['a .env line with AUTH', `NEO4J_USER_AUTH=${PW}`, 'labelled-value', ['BASIC_AUTH=enabled', 'AUTH=oauth2-proxy']],
  ['URL with an empty user', `redis://:${PW}@cache.example.invalid:6379/0`, 'url-credentials', ['redis://cache.example.invalid:6379/0', 'redis://:@cache.example.invalid', 'http://[::1]:8080/path']],
  ['curl -u', `curl -u admin:${PW} https://example.invalid/api`, 'cli-password-flag', ['curl -u admin https://example.invalid/api', 'curl -u "$USER:$PASSWORD" https://example.invalid/', 'curl -u user:<password> https://example.invalid/', 'curl -u admin:password https://example.invalid/', 'curl -u admin: https://example.invalid/', 'curl -U proxy-user-name1 https://example.invalid/', 'wget --user-agent=abc:defghi12 https://example.invalid/']],
  ['curl --user', `curl --user "admin:${PW}" https://example.invalid/api`, 'cli-password-flag', ['curl --user-agent "a:bcdefgh1" https://example.invalid/']],
  ['Authorization: Basic', 'Authorization: Basic YWRtaW46aHVudGVyMjItaW52ZW50ZWQ=', 'basic-header', ['Authorization: Basic <base64 of user:password>', 'Authorization: Basic credentials are sent with every call', 'Authorization: Basic $BASIC', 'Basic authentication is described below', 'Authorization: Basic base64(user:pass)']],
  ['Basic in a curl header', 'curl -H "Authorization: Basic dXNlcjpodW50ZXIyMg==" https://example.invalid/', 'basic-header', ['curl -H "Authorization: Basic ${TOKEN}" https://example.invalid/']],
  ['Cookie', 'Cookie: sid=Xk9mQ2vLp7RtZw', 'cookie-header', ['Cookie: sid=<session id>', 'Cookie: theme=dark', 'Cookie: the browser sends it back on every call', 'cookie: name=value', 'document.cookie = "sid=Xk9mQ2vLp7RtZw"', 'Cookie: sid=$SESSION_ID']],
  ['Set-Cookie', 'Set-Cookie: session=Xk9mQ2vLp7RtZw; Path=/; HttpOnly', 'cookie-header', ['Set-Cookie: session=<id>; Path=/; HttpOnly', 'Set-Cookie: lang=en-US; Max-Age=31536000; Path=/', 'Set-Cookie: theme=dark; Expires=Wed-21-Oct-2026-07h28']],
  ['Password (dev):', `Password (dev): ${PW}`, 'labelled-value', ['Password (dev): <value>', 'Password (dev) is stored in the keychain', 'password (optional): string', 'Password (see the vault for the dev database value): hunter22-x']],
  ['Password [prod] =', `Password [prod] = ${PW}`, 'labelled-value', ['Password [prod]: $PROD_PASSWORD']],
  ['21 blanks after the separator', `password:${' '.repeat(21)}${PW}`, 'labelled-value', [`password:${' '.repeat(21)}<value>`, `password:${' '.repeat(70)}${PW}`]],
  ['60 blanks after the separator', `password =${' '.repeat(60)}${PW}`, 'labelled-value', []],
];

describe('secretFinding: the shapes the second review found open (F5), each with near misses', () => {
  for (const [name, text, rule, near] of ROUND3) {
    it(`hit: ${name}`, () => {
      const f = secretFinding(text);
      expect(f?.rule, text).toBe(rule);
      expect(JSON.stringify(f)).not.toContain('invented');
    });
    for (const n of near) it(`no hit: ${name}: ${n.slice(0, 60)}`, () => expect(secretFinding(n), n).toBeNull());
  }
  it('ordinary prose with the short words does not fire', () => {
    const prose = '# Sign-in\n\nWe pass the value to the auth service. Every test must pass: the log says so. The pw field is hidden.\nAuth: the user signs in once. Pass 1 reads the file, pass 2 writes it. An author may pass a token to the API.\n\n| Check | Pass |\n|---|---|\n| lint | yes |\n| build | 14/14 |\n\n| Auth | Notes |\n|---|---|\n| OAuth2 | default |\n| passkeys | planned |\n';
    expect(secretFinding(prose)).toBeNull();
  });
  it('a short label in a table header is a column', () => {
    expect(secretFinding(`| user | pass |\n|---|---|\n| neo4j | ${PW} |`)?.rule).toBe('table-cell');
    expect(secretFinding(`| user | **pw** |\n|---|---|\n| neo4j | ${PW} |`)?.rule).toBe('table-cell');
    expect(secretFinding('| step | passes |\n|---|---|\n| lint | 14of14 |')).toBeNull();
  });
});
