// The rules for serving the text of a repository file to a page (the computer and a paired phone): which paths may be read at all (a
// folder the owner named, a deny list), and a "looks like a secret" net run on the text before it is shown. Pure: no git, no I/O.
// The git half of the gate (tree entry, read by object id, size cap) is src/git/gated-read.ts; the research page, the research
// import and `dragsilk research check` all go through it, and the documents feature is meant to pass its own policy.
//
// THE GUARANTEE, STATED HONESTLY. What protects a secret is WHERE IT IS: the research folder the owner named, the regular-file rule
// and the deny list. Keep credentials out of that folder. The net is a second line that catches ACCIDENTS: a credential pasted in
// one of the usual written forms. It does not stop an agent or a person who writes a secret in another form (no label, split over
// two lines, encoded, in a sentence): such a text is shown. A hit withholds the WHOLE text. The matched value is never returned,
// logged or put in an error: the answer is the name of the rule and the line number.
//
// THE VERSION OF THE RULES. `GATE_VERSION` is part of the registry import's key and of the proof every imported record carries
// (src/registry/snapshot.ts, src/registry/import.ts `sweepResearch`): when it changes, the next sync reads every research file again
// and blanks what the older rules had let through, even though the repository did not change. Bump it with EVERY change of a rule of
// this file or of src/git/gated-read.ts; test/gate-version.test.ts fails when the code of the rules changed and the number did not.
//
// WHAT THE NET LOOKS AT. The text the page DRAWS (`shownText`, src/lib/shown-text.ts: control characters, soft hyphen, zero-width
// characters, direction marks, joiners, BOM and tag characters removed; the page's `cleanText` is that very function) and three more
// copies of it that can only add hits: its NFKC form (a fullwidth `ｐａｓｓｗｏｒｄ：`, a no-break space), the form with character
// references decoded (`password&#58; V`) and the form with the Markdown backslash escapes removed (`API\_KEY=V`). The text that is served is the first one, so what is judged is what is shown (`gateText`).
// Every line, whatever its length: there is no cut. These are line breaks: `\r\n`, `\n`, `\r`, `\v`, `\f`, U+2028, U+2029 (the line
// number of a hit counts the text as drawn, in the copy that hit; `\v`, `\f` and U+0085 are removed by `shownText`).
//
// THE VALUE RULE (round 3, F2 of the second review). A value runs to the next blank or line break (to `|` in a table cell), or to
// the matching closing quote when it opens with a quote; at most 72 characters are read. The placeholder, code and length tests
// are applied to that WHOLE value, never to a prefix of it. A value is not a secret when the whole of it is a placeholder
// (`<your-password>`, `changeme`, `****`, `${VAR}`, `required`), closes as code (a call ends in `)`, a type in `>`, a path `a::b`), is a
// markdown link, is a path of plain names (`/run/secrets/db`, `config/db.yml`), or is a short list of three or more items of at most 5
// characters.
//
// THE RULES: a private key header; a label (password, passwd, passphrase, secret, token, api key, credential, `identified by`, and
// whole-word `pass`, `pw`, `pwd`, `auth`) with `:`, `=`, `is`, an arrow, a table cell, an HTML cell, a quoted value after a blank
// (`SET PASSWORD 'v'`, `IDENTIFIED BY 'v'`), `--password v`, or a call (`PASSWORD('v')`) and a value of 6 or more characters, also with
// a qualifier (`Password (dev): v`) and up to 64 blanks after the separator; `NAME_PASS=value` with or without `export` or `-e`;
// `NAME_KEY=value` (`login-pair`, `key-name-value` below); a table whose header names a label; a label alone on a line, or a line that
// stops where a value should be (`... password for the staging database is`), with the value on the next line(s); `Bearer <token>`;
// `Authorization: Basic <base64>`; a `Cookie:` or `Set-Cookie:` value; `-p value`, `-pvalue`, `curl -u user:value` after a known
// command, `docker login -p value`, `redis-cli -a value`, `neo4j-admin ... set-initial-password value`; a token with a known prefix; a
// JWT; `scheme://user:value@` and `scheme://:value@`. Rule names (what `dragsilk research check` prints): private-key, labelled-value,
// token-shape, url-credentials, bearer-header, basic-header, cookie-header, export-value, cli-password-flag, table-cell,
// next-line-value, and, new in round 4: login-pair (`Login: neo4j / v`, `default credentials: admin/v`), query-key (`?key=v`,
// `&sig=v`, `?api_key=v`), pgpass-line (`host:5432:db:user:v`), key-name-value (`STRIPE_KEY=v`; not PUBLIC_KEY, PRIMARY_KEY and the like),
// and binary (a NUL byte).
// A sentence is not a value (round 4, m4; round 5, M-B): after a label, a line whose FIRST word is a function word (`without the
// keychain`) or a verb form of the closed list SENTENCE_VERBS (`rotated`, `hashed`, `stored`, `required`, `expired`, ...) and that has
// more words after it is prose (`Token: rotated every 24 hours.`, `Secret: managed by the keychain.`), as is `The token is refreshed`.
// The first word is the one a value would be, so a first word that could be a value is a value whatever follows it (`Password:
// devpass for the local database.` is withheld, as it was before round 4). A quoted value, one with a digit or a symbol in its first
// word and a word alone on the line are values. Round 5 also: what the import is about to store is judged field by field
// (src/registry/snapshot.ts `readResearch`), and a copy with the Markdown backslash escapes removed is judged (`API\_KEY=V`).
//
// MEASURED MISSES (test/read-gate.test.ts, test/read-gate-round4.test.ts: seeded generators, 1,500 to 4,000 random values per cell; the
// third review's generator, seed 20261229, 600 values per cell and 18 kinds of single token, gave the numbers in brackets; the shapes it
// had no row for were measured with the same generator extended). Labelled
// inline forms (`password: P`, `` Password: `P` ``, `password = "P"`, `export DB_PASSWORD=P`, `DB_PASS=P`): 0.0 to 0.3 % (0.1 %), 0 %
// for letters and digits. Where a value stands alone or the label is a word of a sentence the net must also tell a value from an
// ordinary word, so a value of letters only is a hit only when its letters do not look like a word: a table cell or the line under a
// label 1.0 to 1.2 %, `pw: P` 1.0 %, `-p P` 1.0 to 1.2 %, `The password is P` 1.2 % (was 7.8 %; letters and digits x 8: 1 %, was 24 %).
// Round 4 shapes, single-token misses (before: 100 %): `neo4j/P` 1.1 %, `Login: user / P` 1.4 %, `set-initial-password P` 0.4 %, `SET PASSWORD
// 'P'` and `IDENTIFIED BY 'P'` 0.0 %, `docker login -p P` 0.0 %, `redis-cli -a P` 0.1 %, a `.pgpass` line 0.9 %, `STRIPE_KEY=P` 2.6 %, a
// value on the next line after a soft-wrapped sentence 1.0 %, an HTML cell 2.8 %, `?key=P` 19.8 % (a raw value with `& # " ' < > ) ]` in
// it is cut there: a key in a URL is normally written without them).
//
// KNOWN MISSES by form (on purpose or by size): a value with no label and no known shape (a bare token without a known prefix, a
// base64 or hex blob, a licence key, a list of e-mail and password pairs, a bare AWS secret key, a Slack webhook URL, `Use P to log
// in`); a label in another language (`Passwort`), `pin`, a label split by markup (`pass**word**`), `the password was value`,
// `password for neo4j: value`, `password value` with no separator, a heading `# password value`; `htpasswd -b`, `ldapsearch -w`,
// `zip -P`, `smbclient -U user%value`, `AUTH value` and the other commands with a password argument that are not named above; a value
// of fewer than 6 characters; A PASSPHRASE OF PLAIN WORDS wherever it needs a position to be judged (a table cell, the line under a
// label, after `is`, after `-p`, in a soft-wrapped sentence, in an HTML cell: 67 to 100 % missed), and inline (`password: P`) when its
// first word has fewer than 6 characters (`Password: maple river by candle.`); a `-p value` after a command that is not in
// COMMANDS; a database URL whose password is a query parameter other than the keys above; a table value more than 500 rows below its
// header, or in a table split by tabs; a next-line value more than 4 lines below its label (a soft-wrapped value: the very next line
// only); a secret split over two lines, encoded, or reversed; a label written with markup inside the word; anything sensitive that is
// not a credential (customer data, internal addresses, personal data). A zero-width joiner or non-joiner is removed from what is
// shown (an emoji sequence is drawn as its parts, a Persian word loses its joiner): the price of judging what the page draws.
// KNOWN FALSE POSITIVES (the whole file is withheld; the fix is to reword the line): text that quotes secret-shaped values (a
// protocol document with `token: Bearer abcdef1234...`); `token_url: https://...`; `(token: AuthToken)`; `postgres://user:password@localhost/db`;
// a heading `## Token` followed by a line of one word with a digit or of mixed case (`toDoList`); `Pass: all-tests-2026`, `user.pw =
// hash1234`, `pw: 1920x1080`, a `Cookie:` or `Set-Cookie:` line with any value of 6 or more characters (`Cookie: _ga=GA1.2...`), a
// table with a `Password strength` column and a library name such as `zxcvbn` under it, `password: foo|barbaz`, `secret: abc"def`;
// a label and ONE plain word (`credentials: include`, `token: see-below`), a sentence with no period and no function word (`api key:
// rotated quarterly`), `default credentials: neo4j/neo4j`, a markdown reference `[api-token]: #token`, a badge `?token=...` of a CI
// service. Measured on the review's lines: 15 of 97 ordinary lines about tokens and secrets are withheld (was 27 before round 4, 14 after it), of 64 further lines 6 (was 23; the rule was adjusted on those too), of 131 lines of the fourth review 32 (18 at 5626320); of 97 Markdown files of this repository 4 (4.1 %) and of 208 READMEs in node_modules 6 (2.9 %), the same
// files as before (they hold `Label: word` lines of another kind). Where the two lists conflict, withholding wins.
//
// TIME. Linear in the text: every rule inspects a BOUNDED stretch after each place it starts at (at most 72 characters of value, 64
// of blanks, 24 of qualifier or word suffix, 400 of a sentence, 200 of a command's words), the places are found by one forward scan,
// and no rule scans back or re-reads what another start read. The tests do not assert milliseconds: they assert that four times the
// input costs about four times the time, on hostile shapes (about 100 shapes for the net and 13 for the folded copies), with a control
// that shows the check can fail. The worst hostile 512 KB text measured 75 ms (the `Cookie:` shape); the net is synchronous, so
// `gateTexts` (src/git/gated-read.ts) turns the event loop after every file; one file is never cut.

import { shownText } from './shown-text.ts';

// ───────────────────────── paths ─────────────────────────

/**
 * The version of the RULES of this gate: the deny list, the path rules and the net. It is part of the registry import's key
 * (src/registry/snapshot.ts `sourceKey`), so a change of it makes the next sync read every research file again even when the
 * repository did not change, and blank what an older version of the rules had let through. BUMP IT with every change of a rule
 * of this file or of src/git/gated-read.ts: test/gate-version.test.ts pins a hash of both and fails when the rules changed and
 * this number did not (append a line to its table, with the new number: the table is the history of the rules).
 */
export const GATE_VERSION = 7;

/** The sentence a page shows in place of a withheld text. */
export const WITHHELD_SENTENCE = 'This file is not shown: it looks like it holds a secret';
/** The sentence for a name on the deny list. */
export const DENIED_SENTENCE = 'This file is not shown: the name is on the deny list';
/** The sentence for a path that is a link, a folder, a submodule, a binary file or too large. */
export const NOT_PLAIN_SENTENCE = 'This location is not readable: it is not a plain text file of a size the page shows';

/** Segments (case-insensitive) that are never served, even inside the folder an owner named. */
const DENIED_SEGMENTS = new Set([
  '.secrets', 'secrets', 'docker', 'deploy', 'infra', 'k8s', 'terraform', 'seed', '.netrc', '.npmrc', '.pgpass', '.htpasswd',
  '.docker', '.kube', '.aws', '.ssh', '.gnupg', '.pypirc', '.s3cfg', '.my.cnf', '.dockercfg',
]);
/** Segment prefixes: `id_rsa`, `id_rsa.pub`, `kubeconfig-prod`, `.secrets.md`. */
const DENIED_PREFIXES: readonly (readonly [string, string])[] = [
  ['id_rsa', 'is an SSH key'], ['id_ed25519', 'is an SSH key'], ['id_ecdsa', 'is an SSH key'], ['id_dsa', 'is an SSH key'],
  ['kubeconfig', 'is a cluster login file'], ['.secrets.', 'is a secrets file'],
];
/** Segment suffixes. */
const DENIED_SUFFIXES: readonly (readonly [string, string])[] = [
  ['.pem', 'is a key file'], ['.key', 'is a key file'], ['.p12', 'is a key store file'], ['.pfx', 'is a key store file'], ['.jks', 'is a key store file'], ['.keystore', 'is a key store file'],
  ['.kdbx', 'is a password database'], ['.env', 'is an environment file'],
];
/** `service-account*.json`, `service_account*.json`, `client_secret*.json`, `client-secret*.json`: cloud key files. */
const CLOUD_KEY_FILE = /^(?:service[-_]account|client[-_]secret).*\.json$/;
/**
 * Two folder names the `*password*` and `*credential*` rules hid although they are ordinary research topics (I3 of the second review).
 * Only the EXACT part is let through: `password-managers.md`, `password-managers-export/` and `credential-storage.json` stay denied, and
 * every other part of the path is still checked (`credential-storage/secrets/a.md`, `password-managers/.env` are denied). Not let
 * through, on purpose: `1password*` (such a folder may hold an export or an emergency kit) and `.env.example` (often holds real values).
 */
const TOPIC_NAMES = new Set(['password-managers', 'credential-storage']);

/** A deny rule: the reason a name may never be served, or null. The documents feature may pass its own. */
export type DenyRule = (path: string) => string | null;

/** Why a path may never be served by name, or null. Every segment is looked at, not only the file name. */
export function deniedPath(path: string): string | null {
  const segments = path.split('/');
  for (const [at, raw] of segments.entries()) {
    const seg = raw.toLowerCase();
    if (TOPIC_NAMES.has(seg)) continue;
    if (seg.startsWith('.env')) return 'is an environment file';
    if (DENIED_SEGMENTS.has(seg)) return `has a part named ${seg}`;
    if (seg.includes('credential')) return 'is named like a credential';
    if (seg.includes('password')) return 'is named like a password file';
    if (seg.includes('.tfstate')) return 'is a Terraform state file';
    if (seg.includes('.tfvars')) return 'is a Terraform variables file';
    if (CLOUD_KEY_FILE.test(seg)) return 'is a cloud key file';
    for (const [prefix, why] of DENIED_PREFIXES) if (seg.startsWith(prefix)) return why;
    for (const [suffix, why] of DENIED_SUFFIXES) if (seg.endsWith(suffix)) return why;
    // `secrets.md` and `secret.md`: the stem is the whole name (any segment)
    const stem = seg.split('.')[0];
    if (stem === 'secret' || stem === 'secrets') return 'is named like a secret';
    // THE NAME OF A FILE (the last segment only: a topic FOLDER such as `client-secrets-rotation/` or `github-secrets/` is judged by its text, round 6, N-2).
    // Not for a Markdown file (`tokens.md`, `private-keys-explained.md` are research notes and the net reads them). For the others, which can only be
    // served as `.txt` or with no extension: `secret` or `secrets` as a part of the name (`secret_key.txt`, `my-secrets.txt`); for a `.txt` or a name with no
    // extension also the piece `secret` anywhere (`secrets2.txt`, `mysecrets.txt`, `secretkey.txt`) and the names of credential files (`tokens`, `creds`,
    // `private-key`, `api_keys`, `keys`, `htpasswd`, `passwd`); `env.prod` and `.env` as a part of a `.txt` name (`prod.env.txt`); `app.env.ts` is not served.
    if (at === segments.length - 1 && !/\.(?:md|markdown)$/.test(seg)) {
      const words = seg.split(/[._\s-]+/);
      if (words.includes('secret') || words.includes('secrets')) return 'is named like a secret';
      const ext = seg.includes('.') ? seg.slice(seg.lastIndexOf('.') + 1) : '';
      const plain = ext === 'txt' || !seg.includes('.');
      if (plain && seg.includes('secret')) return 'is named like a secret';
      if (plain && /^(?:tokens?|creds?|private[-_]?keys?|privatekeys?|api[-_]?keys?|apikeys?|keys|htpasswd|passwd)(?:\.txt)?$/.test(seg)) return 'is named like a credential file';
      if (/^env\./.test(seg) || (ext === 'txt' && seg.includes('.env.'))) return 'is an environment file';
    }
  }
  return null;
}

/** What may be read: the folder (repository-relative, no trailing slash; null or empty = nothing is readable), the deny rule, and the size cap in bytes. */
export interface ReadPolicy {
  folder: string | null;
  denied: DenyRule;
  maxBytes: number;
}

/** A policy with the built-in deny rule. */
export const readPolicy = (folder: string | null, maxBytes: number, denied: DenyRule = deniedPath): ReadPolicy => ({ folder, denied, maxBytes });

export type PathVerdict = { ok: true } | { ok: false; kind: 'invalid' | 'outside' | 'denied'; text: string };

/**
 * Why `path` may not be read, or ok: NFC, no `..`, empty or dot parts, no leading dash, no `:`, no control character, inside the
 * folder, and not on the deny rule. `kind` says which: `denied` is a name on the deny list (its own sentence, not "outside").
 */
export function pathVerdict(path: string, policy: Pick<ReadPolicy, 'folder' | 'denied'>): PathVerdict {
  const no = (kind: 'invalid' | 'outside' | 'denied', text: string): PathVerdict => ({ ok: false, kind, text });
  const folder = policy.folder;
  if (folder === null || folder === '') return no('outside', 'no research folder is configured, so no repository file is readable');
  if (path === '') return no('invalid', 'is empty');
  if (path.length > 1024) return no('invalid', 'is longer than 1024 characters');
  // eslint-disable-next-line no-control-regex -- the point is to refuse control characters
  if (/[\u0000-\u001f\u007f-\u009f]/.test(path)) return no('invalid', 'has a control character');
  if (/[‎‏‪-‮⁦-⁩​-‍⁠-⁤﻿]/.test(path)) return no('invalid', 'has a text direction or zero-width character');
  if (path.normalize('NFC') !== path) return no('invalid', 'is not in normal form (NFC)');
  if (path.startsWith('-')) return no('invalid', 'may not start with a dash');
  if (path.includes(':')) return no('invalid', 'has a colon');
  if (path.includes('\\')) return no('invalid', 'has a backslash');
  if (path.startsWith('/')) return no('invalid', 'is absolute');
  for (const seg of path.split('/')) {
    if (seg === '') return no('invalid', 'has an empty part (//)');
    if (seg === '.' || seg === '..') return no('invalid', `has a ${seg} part`);
    if (seg.toLowerCase() === '.git') return no('invalid', 'is inside .git');
    if (seg.startsWith('-')) return no('invalid', 'has a part that starts with a dash');
  }
  if (!path.startsWith(`${folder}/`)) return no('outside', `is outside the research folder ${folder}/`);
  const denied = policy.denied(path);
  if (denied !== null) return no('denied', `is not shown: the name is on the deny list (${denied})`);
  return { ok: true };
}

/** `pathVerdict` as the old one-line answer: the reason, or null when the path is readable. */
export function readablePathProblem(path: string, folder: string | null, denied: DenyRule = deniedPath): string | null {
  const v = pathVerdict(path, { folder, denied });
  return v.ok ? null : v.text;
}

/** Only these tree entries are text files: a regular file (100644) or an executable one (100755). 120000 is a symlink, 160000 a submodule. */
export const isRegularFileMode = (mode: string): boolean => mode === '100644' || mode === '100755';

/** A research folder setting: empty (no readable research) or a plain relative path of safe parts. Null when the value is not acceptable. */
export function researchFolderSetting(v: string): string | null {
  const t = v.replace(/\/+$/, '');
  if (t === '') return '';
  if (t.length > 200 || t.startsWith('/')) return null;
  const parts = t.split('/');
  if (parts.some((p) => !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(p) || p === '.git')) return null;
  return t;
}

// ───────────────────────── the net ─────────────────────────

export type SecretRule = 'private-key' | 'labelled-value' | 'token-shape' | 'url-credentials' | 'bearer-header' | 'basic-header' | 'cookie-header' | 'export-value' | 'cli-password-flag' | 'table-cell' | 'next-line-value' | 'login-pair' | 'query-key' | 'pgpass-line' | 'key-name-value' | 'binary';

export interface SecretFinding {
  /** The name of the rule that fired. Never the matched text. */
  rule: SecretRule;
  /** 1-based line of the first hit (a number, never text). */
  line: number;
}

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-\d/;
// A fixed prefix, then one character class with a minimum: each start costs at most the minimum. The JWT shape is `jwtIndex` below.
const TOKEN_SHAPES = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|[sr]k_test_[A-Za-z0-9]{16,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|shp(?:at|ca|pa)_[a-f0-9]{32}|ya29\.[A-Za-z0-9_-]{20,}|dop_v1_[a-f0-9]{40,}|AccountKey=[A-Za-z0-9+/]{40,}|discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{40,}|whsec_[A-Za-z0-9]{24,}|hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{20,}|pypi-AgEI[A-Za-z0-9_-]{50,}|dckr_pat_[A-Za-z0-9_-]{20,}|sntrys_[A-Za-z0-9]{40,}|(?:secret|ntn)_[A-Za-z0-9]{40,}|sbp_[a-f0-9]{40}|lin_api_[A-Za-z0-9]{36,}|dp\.(?:st|pt|ct|sa)\.[A-Za-z0-9._-]{20,}|hvs\.[A-Za-z0-9_-]{20,}|glsa_[A-Za-z0-9]{24,}_[a-f0-9]{8}|ATATT3[A-Za-z0-9_=-]{50,}|SK[a-f0-9]{32}|key-[a-f0-9]{32}\b|\d{8,10}:AA[A-Za-z0-9_-]{33}|dapi[a-f0-9]{32}|Authorization:\s*(?:Token|ApiKey|Digest)\s+\S+)/;
// `://user:pass@host` and `://:pass@host` (an empty user, the usual redis form): the user part is bounded, the rest is one class
const URL_CREDENTIALS = /:\/\/[^\s/:@]{0,64}:[^\s/@]{3,200}@/;
// The long labels match anywhere in a word (`db_password`, `apiTokens`); the short ones (group 1) only as a whole word, see `shortLabelValue`.
const LABELS = /password|passwd|passphrase|pwd|secret|token|api[ _-]?key|apikey|credential|neo4j_auth|identified[ \t]+by|(pass|pw|auth)(?![A-Za-z0-9])/gi;
const LABEL_ONCE = /password|passwd|passphrase|pwd|secret|token|api[ _-]?key|apikey|credential|neo4j_auth/i;
const ANY_LABEL = /pass|pwd|pw|secret|token|api[ _-]?key|apikey|credential|auth|identified/i;
/** A table header cell that is only a short label: `| pass |`, `| **pw** |`, `| Auth: |`. */
const SHORT_HEADER = /^[\s`"'*_]{0,8}(?:pass|pw|auth)[\s`"'*_:]{0,8}$/i;
const BEARER = /\bbearer[ \t]+([A-Za-z0-9._~+/=-]{20,})/gi;
const BASIC = /\bauth(?:orization)?["']?[ \t]{0,8}[:=][ \t]{0,8}["']?basic[ \t]{1,8}([A-Za-z0-9+/_-]{8,}={0,2})/gi;
const COOKIE = /(?<![A-Za-z0-9-])(?:set-)?cookie["']?[ \t]{0,8}:[ \t]{0,8}/gi;
const COOKIE_ATTRIBUTES = new Set(['path', 'domain', 'expires', 'max-age', 'samesite', 'secure', 'httponly', 'priority', 'partitioned']);
const EXPORT = /^[ \t]*export[ \t]+([A-Za-z_][A-Za-z0-9_]{0,63})=/gim;
const COMMAND_WORDS = 'cypher-shell|mysql|mysqladmin|mysqldump|mariadb|psql|pg_dump|pg_restore|mongosh|mongo|redis-cli|sqlcmd|sqlplus|sshpass|curl|docker[ \\t]+login';
const COMMANDS = new RegExp(`(?<![A-Za-z0-9_.-])(?:${COMMAND_WORDS})(?![A-Za-z0-9_-])`, 'gi');
const COMMAND_WORD = new RegExp(`^(?:${COMMAND_WORDS})$`, 'i');

const MAX_VALUE = 64; // characters of a value that are looked at
const MAX_TOKEN = MAX_VALUE + 8; // characters read to find where a value ends
const MAX_SUFFIX = 24;
const MAX_BLANKS = 16; // between a label and its separator
const MAX_BLANKS_AFTER = 64; // between a separator and the value (a column-aligned listing)
const MAX_MARKS = 4;
const MAX_QUALIFIER = 24; // `Password (dev): value`
const TABLE_ROWS = 500;
const TABLE_CELLS = 64;
const NEXT_LINES = 4;
const CLOSE_WINDOW = 160; // how far a call's `)` or a type's `>` is looked for

const isBreak = (c: number): boolean => c === 10 || c === 13 || c === 11 || c === 12 || c === 0x2028 || c === 0x2029;
const isBlank = (c: number): boolean => c === 32 || c === 9;
const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isUpper = (c: number): boolean => c >= 65 && c <= 90;
const isLower = (c: number): boolean => c >= 97 && c <= 122;
const isLetter = (c: number): boolean => isUpper(c) || isLower(c);
const isWordish = (c: number): boolean => isLetter(c) || isDigit(c) || c === 95 || c === 46 || c === 45; // [A-Za-z0-9_.-]
const isMark = (c: number): boolean => c === 34 || c === 39 || c === 96 || c === 42 || c === 93; // " ' ` * ]
const isQuote = (c: number): boolean => c === 34 || c === 39 || c === 96; // " ' `
/** Markup or a bracket in front of a value: " ' ` * _ ( */
const isLead = (c: number): boolean => isQuote(c) || c === 42 || c === 95 || c === 40;
/** Punctuation that may follow a value without being part of what it is: , ; ) . : ! ? * _ " ' ` */
const isTrail = (c: number): boolean => isQuote(c) || c === 44 || c === 59 || c === 41 || c === 46 || c === 58 || c === 33 || c === 63 || c === 42 || c === 95;
const isBase64Url = (c: number): boolean => isLetter(c) || isDigit(c) || c === 95 || c === 45;

function lineEndFrom(text: string, i: number): number {
  while (i < text.length && !isBreak(text.charCodeAt(i))) i++;
  return i;
}
function lineStartBefore(text: string, i: number): number {
  while (i > 0 && !isBreak(text.charCodeAt(i - 1))) i--;
  return i;
}
/** The start of the line after the one that ends at `end` (a `\r\n` is one break). */
const nextLineStart = (text: string, end: number): number => (text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10 ? end + 2 : end + 1);

/** The 1-based line number of an index (a `\r\n` is one break). Only called once, for a hit. */
function lineOf(text: string, idx: number): number {
  let n = 1;
  for (let i = 0; i < idx; i++) {
    const c = text.charCodeAt(i);
    if (!isBreak(c)) continue;
    if (c === 13 && text.charCodeAt(i + 1) === 10) continue; // counted at the \n
    n++;
  }
  return n;
}

// ── where a value ends ──

/**
 * The value that starts at `v0` on a line that ends at `end`: it runs to the next blank or line break, or, when it opens with a quote
 * (" ' `), to the matching closing quote. It is NOT cut at | " ' ` , ; ) inside the value (round 2 did, and lost every generated
 * password with one of them in its first six characters). `cell` = the value is a table cell, so a `|` ends it. Reads at most about
 * 150 characters. The answer is [a, b), without the quotes; null when nothing is there.
 */
function readValue(text: string, v0: number, end: number, cell: boolean): { a: number; b: number } | null {
  const lim = Math.min(end, v0 + MAX_TOKEN);
  let j = v0;
  while (j < lim) {
    const c = text.charCodeAt(j);
    if (isBlank(c) || isBreak(c) || (cell && c === 124)) break;
    j++;
  }
  if (j === v0) return null;
  const q = text.charCodeAt(v0);
  if (!isQuote(q)) return { a: v0, b: j };
  // the token to the blank is quoted as a whole (`"P"`, `"P",`): the value is what is between, even when it holds that quote itself
  let tb = j;
  for (let n = 0; n < 3 && tb - 1 > v0 && text.charCodeAt(tb - 1) !== q && isTrail(text.charCodeAt(tb - 1)); n++) tb--;
  if (tb - 1 > v0 && text.charCodeAt(tb - 1) === q) {
    const inner = text.slice(v0 + 1, tb - 1);
    const quote = text[v0]!;
    // `"abc","x":"def"` is three strings, not one value
    if (!inner.includes(`${quote},`) && !inner.includes(`${quote}:`)) return { a: v0 + 1, b: tb - 1 };
  }
  // the first closing quote on the line; a quoted phrase (a blank inside) is judged by its first word, as an unquoted value is
  const lim2 = Math.min(end, v0 + 1 + MAX_TOKEN);
  let blank = -1;
  for (let c1 = v0 + 1; c1 < lim2; c1++) {
    const c = text.charCodeAt(c1);
    if (c === q) {
      if (blank >= 0) return { a: v0 + 1, b: blank };
      if (c1 === v0 + 1) return { a: v0, b: j }; // `""` and then more: marks in front of a value, not an empty string
      // a closing quote is followed by a blank, the end or punctuation; a quote in the middle of a token (`'O@oGg'RZwD*]`) is part of an unquoted value
      const after = c1 + 1 < end ? text.charCodeAt(c1 + 1) : 32;
      if (isBlank(after) || isBreak(after) || isTrail(after) || after === 125 || after === 93 || after === 124) return { a: v0 + 1, b: c1 };
      return { a: v0, b: j };
    }
    if (blank < 0 && (isBlank(c) || (cell && c === 124))) blank = c1;
  }
  return { a: v0 + 1, b: j }; // no closing quote: the token itself
}

// ── what counts as a value ──

/** A value that is a placeholder as a WHOLE (never as a prefix): `$PASSWORD`, `${DB_PASSWORD}`, `<your password>`, `[REDACTED]`, `{{ secret }}`, `%PASSWORD%`, `***`, `xxxx`, `...`. */
const PLACEHOLDER_SHAPE = /(?:\$\{\{[^}]{0,80}\}\}|\$\([^)]{0,80}\)|\$\{?(?:[A-Z_][A-Z0-9_]*|[a-z_][a-z_]*)\}?|%[A-Za-z_][A-Za-z0-9_]*%|\{\{[^}]{0,80}\}\}|\{[A-Za-z_][A-Za-z0-9_ .-]{0,40}\}|\[[A-Za-z*.][A-Za-z0-9 _.*-]{0,40}\]|<[A-Za-z][A-Za-z0-9 _.-]{0,60}>|\*+|[xX]{3,}|\.{2,}|…)/y;
/** A reference to a secret store, not a secret: `keychain:my-app/neo4j`, `env:NAME`, `vault:path`, `op://vault/item`. */
const STORE_REFERENCE = /^(?:keychain|env|vault|file|op|ssm|kms|secretsmanager):/i;
const PLACEHOLDER_WORDS = new Set(['changeme', 'change-me', 'change_me', 'example', 'placeholder', 'redacted', 'hidden', 'omitted', 'none', 'null', 'undefined', 'true', 'false', 'todo', 'tbd', 'stored', 'required', 'optional', 'empty', 'unset', 'missing', 'random', 'generated', 'secret', 'password', 'token', 'keychain', 'bearer', 'string', 'read', 'used', 'never', 'kept', 'shown', 'masked', 'dummy', 'sample', 'test', 'passwd', 'passphrase']);
/** First words of a letters-only value that make it a placeholder phrase: `your-password`, `my_secret`, `env-var`, `keychain-item`. */
const PLACEHOLDER_FIRST = new Set(['your', 'my', 'env', 'example', 'placeholder', 'changeme', 'dummy', 'sample', 'fake', 'never', 'keychain', 'redacted', 'masked', 'hidden']);
const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with', 'and', 'or', 'not', 'is', 'are', 'be', 'it', 'as', 'from', 'must', 'should', 'will', 'can', 'no', 'do', 'does', 'this', 'that', 'if']);
const CODE_CALL = /^[A-Za-z_][A-Za-z0-9_.]*\(/;
const CODE_TYPE = /^[A-Za-z_][A-Za-z0-9_]*<[A-Za-z_]/;
const CODE_ACCESS = /^(?:process\.env|os\.environ|getenv|System\.getenv|ENV\[)/;
/** `KeyringEntry::new`, `std::env::var`, `Vec::<u8>::new`: a path of names, not two colons anywhere. */
const CODE_PATH = /[A-Za-z0-9_>]::[A-Za-z_<*]/;
/** A list of three or more short items, not one value: `a,b,c,d,e`, `[a,b,c]`, `no;yes;maybe` (no item has 6 characters, so none was ever a value on its own). */
const SHORT_LIST = /^[[({]?[A-Za-z0-9_-]{1,5}([,|;])[A-Za-z0-9_-]{1,5}(?:\1[A-Za-z0-9_-]{1,5}){1,20}[\])}]?$/;
const MARKDOWN_LINK = /^\[[^\]]{0,80}\]\(/;
const WORDS_ONLY = /^[A-Za-z]+(?:[-_][A-Za-z]+)*$/;

/** A placeholder shape that starts at `a` (or behind up to three quotes or marks) and is the whole value: after it only closing punctuation, then a blank, a `|` or the end of the line. */
function placeholderAt(text: string, a: number): boolean {
  for (let s = a, n = 0; n <= 3 && s < text.length; s++, n++) {
    PLACEHOLDER_SHAPE.lastIndex = s;
    if (PLACEHOLDER_SHAPE.test(text)) {
      let e = PLACEHOLDER_SHAPE.lastIndex;
      for (let k = 0; k < 4 && e < text.length && isTrail(text.charCodeAt(e)); k++) e++;
      if (e >= text.length) return true;
      const c = text.charCodeAt(e);
      if (isBlank(c) || isBreak(c)) return true;
      // the end of a table cell: a `|` and then a blank or the end (`$V|@x` is a value)
      const after = e + 1 < text.length ? text.charCodeAt(e + 1) : 32;
      if (c === 124 && (isBlank(after) || isBreak(after))) return true;
    }
    if (!isLead(text.charCodeAt(s))) break;
  }
  return false;
}

/**
 * Does the expression that starts at `from` close as code does? `ch` is the `)` of a call or the `>` of a type. When the token itself
 * (to the next blank) holds one, it must END the token, with only closing punctuation after it (`getpass()`, `Option<String>,`); when it
 * holds none, one must follow on the line within `CLOSE_WINDOW` characters (`get("a", "b")`). `bS(RX-O-Y$h)TG30` is a value.
 */
function closesAsCode(text: string, from: number, ch: number): boolean {
  const lim = Math.min(text.length, from + CLOSE_WINDOW);
  let last = -1;
  let i = from;
  for (; i < lim; i++) {
    const c = text.charCodeAt(i);
    if (isBlank(c) || isBreak(c)) break;
    if (c === ch) last = i;
  }
  if (last >= 0) {
    for (let k = last + 1; k < i; k++) {
      const c = text.charCodeAt(k);
      if (!(isTrail(c) || c === 93 || c === 125 || c === 62)) return false;
    }
    return true;
  }
  for (; i < lim; i++) {
    const c = text.charCodeAt(i);
    if (c === ch) return true;
    if (isBreak(c)) return false;
  }
  return false;
}

/** The value without the markup, brackets and closing punctuation around it: `**hunter22**,` is `hunter22`. Used for the word tests only; the length test is on the whole value. */
function coreOf(tok: string): string {
  let a = 0;
  let b = tok.length;
  while (a < b && isLead(tok.charCodeAt(a))) a++;
  while (b > a && isTrail(tok.charCodeAt(b - 1))) b--;
  return tok.slice(a, b);
}

/** Is the value at [a, b) a placeholder, a code expression or a reference rather than a value? Tests of the WHOLE value, never of a prefix. */
function notAValue(text: string, a: number, b: number): boolean {
  if (placeholderAt(text, a)) return true;
  const core = coreOf(text.slice(a, Math.min(b, a + MAX_TOKEN)));
  if (core === '') return false;
  if (STORE_REFERENCE.test(core) || CODE_ACCESS.test(core) || CODE_PATH.test(core) || MARKDOWN_LINK.test(core) || SHORT_LIST.test(core)) return true;
  // a call needs its `)` and a type its `>` on the line: `getpass()`, `Option<String>`; `aB3(x9!Kq` and `ab<cd!ef9` are values
  if (CODE_CALL.test(core) && closesAsCode(text, a, 41)) return true;
  if (CODE_TYPE.test(core) && closesAsCode(text, a, 62)) return true;
  const lower = core.toLowerCase();
  if (PLACEHOLDER_WORDS.has(lower)) return true;
  if (WORDS_ONLY.test(core) && PLACEHOLDER_FIRST.has(lower.split(/[-_]/)[0]!)) return true;
  return false;
}

/** Prose rather than a value: a hyphenated or underscored phrase of three or more words with a stop word in it (`the-agent-must-not-see-it`, `encrypted-at-rest`, `refresh-on-401`). */
function looksLikeProse(tok: string): boolean {
  if (!/^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+$/.test(tok)) return false;
  const parts = tok.toLowerCase().split(/[-_]/);
  return parts.length >= 3 && parts.some((p) => STOP_WORDS.has(p));
}

/** A digit or one of ! @ # $ % ^ & * in the token: a plain word after `is`, a space or in a table cell is prose. */
const hasDigitOrSymbol = (tok: string): boolean => /[0-9!@#$%^&*]/.test(tok);

// The 200 most frequent letter pairs of English text. A word, a name or an identifier is mostly made of them; a generated string is not.
const COMMON_PAIRS = new Set(
  ('th he in er an re on at en nd ti es or te of ed is it al ar st to nt ng se ha as ou io le ve co me de hi ri ro ic ne ea ra ce li ch ll be ma si om ur ca el ta la ns di fo ho pe ec pr no ct us ac ot il tr ly nc et ut ss so rs un lo wa ge ie wh ee wi em ad ol rt po we na ul ni ts mo ow pa im mi ai sh ir su id os iv ia am fi ci vi pl ig tu ev ld ry mp fe bl ab gh ty op wo sa ay ex ke fr oo av ag if ap gr od bo sp rd do uc bu ei ov by rm ep tt oc fa ef cu rn sc gi da yo cr cl du ga qu ue ff ba ey ls va um pp ua up lu go ht ru ug ds lt pi rc rr eg au ck ew mu br bi pt ak pu ui rg ib tl ny ki rk ys ob mm fu ph og ms ye ud mb ip ub oi rl gu dr hr cc tw').split(' '),
);

/**
 * Do the letters of a token look generated rather than written? Two signs, either is enough: the case changes like no identifier does
 * (three or more humps of under three letters each: `kQzPmWxa`, not `getUserName`), or fewer than half of the letter pairs are common
 * English pairs (`xqzvkjwp`, not `kubectl`). Only for a single word of 6 or more letters where a value is expected by POSITION (a table
 * column under a label, the line under a label, after `-p`): there a word without a digit is otherwise taken for prose.
 */
function looksGenerated(tok: string): boolean {
  if (tok.length > MAX_VALUE * 3) return false;
  const letters = tok.replace(/[^A-Za-z]/g, '');
  if (letters.length < 6 || letters.length * 2 < tok.length) return false;
  let humps = 1;
  for (let i = 1; i < letters.length; i++) if (isLower(letters.charCodeAt(i - 1)) && isUpper(letters.charCodeAt(i))) humps++;
  if (humps >= 3 && letters.length < humps * 3) return true;
  const lower = letters.toLowerCase();
  let common = 0;
  for (let i = 1; i < lower.length; i++) if (COMMON_PAIRS.has(lower.slice(i - 1, i + 1))) common++;
  return common * 2 < lower.length - 1;
}

/** What stands in front of `PASSWORD 'v'` in SQL. */
const SQL_PASSWORD = /(?:set|with|to)[ \t]+$/i;
/** Words that open a sentence, not a value: `without the keychain`, `because tokens expire`. A word of this list is a function word only when more follows it on the line. */
const FUNCTION_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'not', 'no', 'is', 'are', 'was', 'were', 'be', 'been', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'without', 'within', 'because', 'before', 'after', 'between', 'through', 'during', 'under', 'over', 'against', 'about', 'across', 'around', 'should', 'would', 'could', 'cannot', 'please', 'unless', 'except', 'instead', 'rather', 'whether', 'either', 'neither', 'another', 'every', 'always', 'never', 'usually', 'often', 'only', 'also', 'just', 'then', 'than', 'when', 'while', 'where', 'which', 'whose', 'your', 'their', 'there', 'these', 'those', 'other', 'such', 'some', 'any', 'each', 'both', 'more', 'most', 'less', 'least', 'into', 'upon', 'until', 'since', 'though', 'although', 'however', 'therefore', 'otherwise', 'nothing', 'nobody', 'something', 'everything', 'anything', 'someone', 'everyone', 'per', 'once', 'up', 'out', 'off', 'as', 'it', 'its', 'this', 'that', 'we', 'you', 'they', 'if', 'so', 'do', 'does', 'did', 'has', 'have', 'had', 'will', 'can', 'may', 'must', 'all']);
/**
 * The verb forms (and a few adjectives) that open a sentence about a credential: `Token: rotated every 24 hours.`, `Secret: managed by the keychain.`. A CLOSED
 * list, on purpose: the first word after a label is the word a value would be, so only a word that is not one of those is a value (round 5, M-B of the
 * fourth review: `Password: devpass for the local database.` is a value followed by a sentence). Not a rule on endings: `-ed` words are passwords too.
 */
const SENTENCE_VERBS = new Set(['rotated', 'rotates', 'hashed', 'stored', 'kept', 'required', 'changed', 'expired', 'expires', 'expire', 'issued', 'supplied', 'managed', 'encrypted', 'scoped', 'short-lived', 'valid', 'refreshed', 'validated', 'checked', 'injected', 'loaded', 'sent', 'written', 'entered', 'asked', 'delegated', 'handled', 'created', 'generated', 'derived', 'shared', 'passed', 'saved', 'removed', 'revoked', 'renewed', 'signed', 'verified', 'logged', 'masked', 'redacted', 'read', 'used', 'set', 'limited', 'exchanged', 'opaque', 'refresh']);
/** One ordinary word of a sentence: letters in lower case (the first may be a capital), at most one hyphen; or a small number. */
const SENTENCE_WORD = /^(?:[A-Za-z][a-z]{0,15}(?:-[a-z]{1,12})?|[0-9]{1,4}[a-z]{0,3})$/;

/**
 * Is what follows a label a sentence, not a value (m4 of the third review: `Token: rotated every 24 hours.`, `Secret: managed by the keychain.`)? The FIRST word
 * decides, because it is the one a value would be (M-B of the fourth review): it must be a function word (`without the keychain`) or a verb form of the
 * closed list `SENTENCE_VERBS` (`rotated`, `hashed`, `stored`, `required`, `expired`, ...), and something must follow it on the line (a function word or a
 * verb alone is the value: `Password: because`). A first word that could be a value (`devpass`, `tracker`, `letmein`, `sunshine`) is a value whatever
 * follows (`for the local database.`, `is the dev one.`, `(the same as staging)`). A quoted value is never a sentence. Reads at most 400 characters.
 */
function proseAfterLabel(text: string, a: number, end: number): boolean {
  if (a > 0 && isQuote(text.charCodeAt(a - 1))) return false; // a quoted value is a value
  const line = text.slice(a, Math.min(end, a + 400));
  const firstEnd = line.search(/[ \t]/);
  if (firstEnd < 0) return false; // the word alone on the line is the value
  const first = line.slice(0, firstEnd).replace(/[,;:.!?)*_`"']+$/, '').replace(/^[(*_`"']+/, '').toLowerCase();
  if (!SENTENCE_WORD.test(first) && !first.includes('-')) return false;
  if (!(FUNCTION_WORDS.has(first) || SENTENCE_VERBS.has(first))) return false;
  const rest = line.slice(firstEnd);
  if (!/[A-Za-z0-9]/.test(rest)) return false; // nothing follows
  // THE REST OF THE LINE IS LOOKED AT TOO (N-1 of the fifth review): a sentence that names the value later (`changed to Qm7xK2pL9vRt`, `rotated, now V`,
  // `issued V on Monday`) is not prose. A later word that looks generated, or a long one that mixes letters with digits or symbols, is a value.
  for (const w of rest.split(/[ \t]+/)) {
    const t = w.replace(/^[(*_`"']+/, '').replace(/[,;:.)*_`"']+$/, '');
    if (t.length < 6) continue;
    if (looksGenerated(t) || (t.length >= 9 && /[A-Za-z]/.test(t) && (/[0-9]/.test(t) || /[!@#$%^&*]/.test(t)))) return false;
  }
  return true;
}

/** `</td><td>` or `</th>` then `<td>`, with the line breaks and blanks between: what stands between a label cell and its value cell in HTML. */
const HTML_CELLS = /<\/t[dh]>[ \t\r\n]{0,60}<t[dh](?:[ \t][^>]{0,80})?>[ \t\r\n]{0,16}/iy;

/** The value of an HTML cell that starts at `v0`: up to the next `<` or blank, at most MAX_TOKEN characters; null when empty. */
function htmlCellValue(text: string, v0: number): { a: number; b: number } | null {
  const lim = Math.min(text.length, v0 + MAX_TOKEN);
  let j = v0;
  while (j < lim) {
    const c = text.charCodeAt(j);
    if (c === 60 || isBlank(c) || isBreak(c)) break;
    j++;
  }
  return j === v0 ? null : { a: v0, b: j };
}

interface Cursor {
  lineStart: number;
  lineEnd: number;
  tableSkipUntil: number;
}

/** The value after a label that ends at `k` on a line that ends at `end`: true when it is a value. Reads at most ~400 characters. */
function inlineValue(text: string, labelStart: number, k: number, end: number, label: string): boolean {
  let p = k;
  if (p < end) {
    const c = text.charCodeAt(p);
    if (isLetter(c)) {
      // `passwordless`, `tokenizer`, `secretary` are other words; `tokens`, `secrets`, `passwordHash` are the label
      const plural = (c === 115 || c === 83) && !(p + 1 < end && isLetter(text.charCodeAt(p + 1)));
      const camel = isLower(text.charCodeAt(k - 1)) && isUpper(c);
      if (!plural && !camel) return false;
    }
  }
  let n = 0;
  while (p < end && n < MAX_SUFFIX && isWordish(text.charCodeAt(p))) {
    p++;
    n++;
  }
  if (n === MAX_SUFFIX) return false;
  const afterWord = p;
  const skipMarksAndBlanks = (): void => {
    let marks = 0;
    while (p < end && marks < MAX_MARKS && isMark(text.charCodeAt(p))) {
      p++;
      marks++;
    }
    let blanks = 0;
    while (p < end && blanks < MAX_BLANKS && isBlank(text.charCodeAt(p))) {
      p++;
      blanks++;
    }
  };
  skipMarksAndBlanks();
  if (p >= end) return false;
  // a call that is handed the value: `PASSWORD('v')`, `changePassword("v")` (the quote follows the bracket at once)
  if (text.charCodeAt(p) === 40 && p === afterWord && isQuote(text.charCodeAt(p + 1))) {
    const v = readValue(text, p + 1, end, false);
    if (v === null || v.b - v.a < 6 || text.charCodeAt(v.b + 1) !== 41 || notAValue(text, v.a, v.b)) return false;
    const core = coreOf(text.slice(v.a, v.b));
    return /[A-Za-z0-9]/.test(core) && (hasDigitOrSymbol(core) || looksGenerated(core)) && !looksLikeProse(core);
  }
  // a qualifier in brackets between the label and its separator: `Password (dev): v`, `Password [prod] = v`
  let qualified = false;
  const open = text.charCodeAt(p);
  if (open === 40 || open === 91) {
    const close = open === 40 ? 41 : 93;
    let q = p + 1;
    while (q < end && q - p <= MAX_QUALIFIER && text.charCodeAt(q) !== close) q++;
    if (q < end && text.charCodeAt(q) === close) {
      qualified = true;
      p = q + 1;
      skipMarksAndBlanks();
      if (p >= end) return false;
    }
  }
  let sep: 'sym' | 'cell' | 'is' | 'space' | 'quoted' | 'html' | null = null;
  const c = text.charCodeAt(p);
  if (c === 58 || c === 61) {
    sep = 'sym';
    p += c === 61 && text.charCodeAt(p + 1) === 62 ? 2 : 1; // `=>`
    if (text.charCodeAt(p) === 61) p++; // `==` and `:=`
  } else if (qualified) {
    return false; // after a qualifier only `:` and `=` count
  } else if (c === 124) {
    sep = 'cell';
    p++;
  } else if (c === 60 && ((HTML_CELLS.lastIndex = p), HTML_CELLS.test(text))) {
    // `<td>password</td><td>v</td>`: the value is in the next cell
    sep = 'html';
    p = HTML_CELLS.lastIndex;
  } else if ((c === 39 || c === 34) && p > afterWord && !(labelStart >= 2 && text.charCodeAt(labelStart - 1) === 45 && text.charCodeAt(labelStart - 2) === 45)) {
    sep = 'quoted'; // `SET PASSWORD 'v'`, `IDENTIFIED BY 'v'`: a label, a blank and a quoted value (not `--password 'v'`: that is the flag form below)
  } else if (c === 45 && text.charCodeAt(p + 1) === 62) {
    sep = 'sym';
    p += 2;
  } else if ((c === 105 || c === 73) && (text.charCodeAt(p + 1) === 115 || text.charCodeAt(p + 1) === 83) && isBlank(text.charCodeAt(p + 2))) {
    sep = 'is';
    p += 2;
  } else if (labelStart >= 2 && text.charCodeAt(labelStart - 1) === 45 && text.charCodeAt(labelStart - 2) === 45 && p > afterWord) {
    sep = 'space'; // `--password hunter2`
  }
  if (sep === null) return false;
  // the closing marks of a bold label: `**Password:** value` (only when a blank follows them, so `password:**x9` keeps its stars)
  let m = p;
  while (m < end && m - p < MAX_MARKS && (text.charCodeAt(m) === 42 || text.charCodeAt(m) === 95)) m++;
  if (m > p && m < end && isBlank(text.charCodeAt(m))) p = m;
  let skipped = 0;
  while (p < end && skipped < MAX_BLANKS_AFTER && isBlank(text.charCodeAt(p))) {
    p++;
    skipped++;
  }
  if (sep === 'sym' && text.charCodeAt(p) === 60) {
    HTML_CELLS.lastIndex = p; // `<td>Password:</td><td>v</td>`
    if (HTML_CELLS.test(text)) {
      sep = 'html';
      p = HTML_CELLS.lastIndex;
    }
  }
  const v = sep === 'html' ? htmlCellValue(text, p) : readValue(text, p, end, sep === 'cell');
  if (v === null || v.b - v.a < 6) return false; // the length test is on the whole value
  if (notAValue(text, v.a, v.b)) return false;
  const core = coreOf(text.slice(v.a, v.b));
  if (!/[A-Za-z0-9]/.test(core)) return false; // `password: ------`
  if (sep === 'cell') {
    // the whole next cell must be this one word
    let q = v.b;
    let b = 0;
    while (q < end && b < MAX_BLANKS + MAX_MARKS && (isBlank(text.charCodeAt(q)) || isMark(text.charCodeAt(q)))) {
      q++;
      b++;
    }
    if (q < end && text.charCodeAt(q) !== 124) return false;
  }
  // after `is` a plain word is prose (`the token is refreshed`), unless its letters look generated (`the password is kQzPmWxa`)
  if (sep === 'is') return (hasDigitOrSymbol(core) || looksGenerated(core)) && !proseAfterLabel(text, v.a, end);
  if (sep === 'cell') return hasDigitOrSymbol(core);
  if (looksLikeProse(core) || PLAIN_ABS_PATH.test(core) || PLAIN_PATH_WORDS.test(core)) return false;
  if (sep === 'html') return hasDigitOrSymbol(core) || looksGenerated(core);
  // SQL says it twice: `SET PASSWORD 'v'`, `WITH PASSWORD 'v'`, `IDENTIFIED BY 'v'`: the quoted word is the password, plain or not
  if (sep === 'quoted') return hasDigitOrSymbol(core) || looksGenerated(core) || label.startsWith('identified') || SQL_PASSWORD.test(text.slice(Math.max(0, labelStart - 8), labelStart));
  // `--password v`: the word after the flag is the password, plain or not
  if (sep === 'space') return afterWord === k ? !proseAfterLabel(text, v.a, end) : hasDigitOrSymbol(core); // `--password-stdin registry` and `--password-file path` are flags, not the word after the label
  if (label === 'token' && /^[0-9]+$/.test(core)) return false; // `token: 100000` is a count
  // `Token: rotated every 24 hours.` is a sentence, not a value (m4)
  return !proseAfterLabel(text, v.a, end);
}

/** Values after `pass`, `pw`, `auth` that are a login scheme, a state or a result, not a secret: `auth: oauth2-pkce`, `AUTH=enabled`, `pass: yes`. Compared with the first run of letters of the value. */
const SHORT_LABEL_WORDS = new Set(['oauth', 'oidc', 'openid', 'saml', 'ldap', 'kerberos', 'ntlm', 'mtls', 'jwt', 'basic', 'bearer', 'digest', 'scram', 'plain', 'native', 'trust', 'peer', 'ident', 'session', 'cookie', 'cookies', 'header', 'headers', 'query', 'passkey', 'passkeys', 'webauthn', 'anonymous', 'apikey', 'login', 'enabled', 'disabled', 'always', 'default', 'failed', 'passed', 'success', 'skipped', 'mandatory', 'local', 'internal', 'external', 'public', 'private', 'server', 'client', 'proxy', 'sso', 'totp', 'hmac', 'sha', 'md', 'api', 'key', 'token', 'user', 'username', 'password', 'http', 'https']);

/** Does the value start with one of `SHORT_LABEL_WORDS` (its first part before any punctuation, digits at its end dropped: `oauth2-pkce`, `JWT-RS256`, `basic`)? */
function schemeWord(core: string): boolean {
  const first = core.toLowerCase().split(/[^a-z0-9]/, 1)[0]!.replace(/[0-9]+$/, '');
  return SHORT_LABEL_WORDS.has(first);
}
/** A path and nothing else: `/run/secrets/db`, `~/.netrc`, `./secrets/db.txt`. */
const PATH_VALUE = /^(?:\.{0,2}\/|~\/)[A-Za-z0-9._/~-]*$/;
/** A relative path of plain lower-case names (`docs/authentication.md`, `config/db.yml`) and a cache key (`user:123`, `session:abc-def`): not a credential. A random string with a slash or a colon in it is not either shape. */
const PLAIN_PATH = /^[a-z][a-z0-9._-]*(?:\/[a-z][a-z0-9._-]*)+$/;
/** `/run/secrets/db`, `~/.config/app`, `./keys`: an absolute or home path of plain lower-case names. */
const PLAIN_ABS_PATH = /^(?:\.{0,2}|~)(?:\/[a-z.][a-z0-9._-]*)+\/?$/;
/** The same with names of letters only (no digit): `config/db.yml` is a path, `neo4j/hunter22` is a pair. */
const PLAIN_PATH_WORDS = /^[a-z][a-z._-]*(?:\/[a-z][a-z._-]*)+$/;
const PLAIN_KEY = /^[a-z][a-z0-9_.-]*(?::[a-z0-9][a-z0-9_.-]*)+$/;

/**
 * The value after a SHORT label (`pass`, `pw`, `auth`) that ends at `k`. Bounded on purpose, because these are ordinary words: the label
 * must be a whole word (`DB_PASS`, `"pw"`, `userAuth`; not `bypass`, `passes`, `OAuth`), the separator must be `:` or `=` right after it
 * (so `pass the value` and `auth is required` never start), and the value must not be a path, a scheme word or prose. `NAME_PASS=value`
 * with no blank around the `=` (a `.env` line, `docker run -e DB_PASS=value`, a query string) may be a plain word; in every other form
 * the value needs a letter and a digit or symbol.
 */
function shortLabelValue(text: string, labelStart: number, k: number, end: number): boolean {
  if (labelStart > 0) {
    const b = text.charCodeAt(labelStart - 1);
    if (isDigit(b)) return false;
    if (isLetter(b) && !(isLower(b) && isUpper(text.charCodeAt(labelStart)))) return false; // `bypass`, `OAuth`; `userAuth` is the label
  }
  let p = k;
  let marks = 0;
  while (p < end && marks < MAX_MARKS && isMark(text.charCodeAt(p))) {
    p++;
    marks++;
  }
  let blanks = 0;
  while (p < end && blanks < MAX_BLANKS && isBlank(text.charCodeAt(p))) {
    p++;
    blanks++;
  }
  if (p >= end) return false;
  const c = text.charCodeAt(p);
  if (c !== 58 && c !== 61) return false;
  const c2 = text.charCodeAt(p + 1);
  if (c === 61 && (c2 === 61 || c2 === 62) && (blanks > 0 || isBlank(text.charCodeAt(p + 2)))) return false; // `auth == x`, `pass => x` are code
  p++;
  if (c === 58 && text.charCodeAt(p) === 61) p++; // `:=`
  const assignment = c === 61 && marks === 0 && blanks === 0 && p < end && !isBlank(text.charCodeAt(p));
  let skipped = 0;
  while (p < end && skipped < MAX_BLANKS_AFTER && isBlank(text.charCodeAt(p))) {
    p++;
    skipped++;
  }
  const v = readValue(text, p, end, false);
  if (v === null || v.b - v.a < 6) return false;
  if (notAValue(text, v.a, v.b)) return false;
  const core = coreOf(text.slice(v.a, v.b));
  if (!/[A-Za-z0-9]/.test(core) || PATH_VALUE.test(core)) return false; // nothing, or a path
  if (looksLikeProse(core) || schemeWord(core)) return false;
  if (assignment) return true;
  return /[A-Za-z]/.test(core) && (hasDigitOrSymbol(core) || looksGenerated(core));
}

/** A single word that can be a value on its own (a table cell, a line under a label): at least 6 characters, no blank inside, not a placeholder, and a digit or a symbol or letters that look generated. */
function standaloneValue(raw: string, numericIsCount: boolean): boolean {
  const t = raw.trim().replace(/^(?:[-*>]\s+)/, '').replace(/^[`"'*_]+/, '').replace(/[`"'*_,;]+$/, '');
  if (t.length < 6 || t.length > MAX_VALUE * 3 || /\s/.test(t)) return false;
  if (numericIsCount && /^[0-9][0-9,._]*[kKmM%]?$/.test(t)) return false;
  if (notAValue(t, 0, t.length)) return false;
  if (looksLikeProse(coreOf(t))) return false;
  return hasDigitOrSymbol(t) || looksGenerated(t);
}

/** Is this line, as far as it goes, only a label (`## Password`, `**Password**:`, `password:`)? `k` is the end of the label. */
function labelOnlyLine(text: string, labelStart: number, k: number, lineStart: number, end: number): boolean {
  if (labelStart - lineStart > 48) return false;
  const prefix = text.slice(lineStart, labelStart);
  if (prefix.includes('|') || prefix.trim().split(/\s+/).filter((w) => w !== '' && !/^[#>*_`'"-]+$/.test(w)).length > 3) return false;
  let p = k;
  let n = 0;
  while (p < end && n < MAX_SUFFIX && isWordish(text.charCodeAt(p))) {
    p++;
    n++;
  }
  if (n === MAX_SUFFIX) return false;
  let seps = 0;
  for (let steps = 0; p < end && steps < 40; steps++, p++) {
    const c = text.charCodeAt(p);
    if (isBlank(c) || isMark(c) || c === 95) continue;
    if ((c === 58 || c === 61) && seps === 0) {
      seps++;
      continue;
    }
    return false;
  }
  return p >= end;
}

/** The value on one of the next lines after a label-only line: its start index, or -1. */
function nextLineValue(text: string, end: number): number {
  let pos = end < text.length ? nextLineStart(text, end) : text.length;
  for (let seen = 0; seen < NEXT_LINES && pos < text.length; seen++) {
    let e = pos;
    while (e < text.length && e - pos <= 200 && !isBreak(text.charCodeAt(e))) e++;
    if (e - pos > 200) return -1;
    const line = text.slice(pos, e).trim();
    if (line === '' || /^(?:```|~~~)[A-Za-z0-9_-]{0,20}$/.test(line)) {
      pos = e < text.length ? nextLineStart(text, e) : text.length;
      continue;
    }
    return standaloneValue(line, false) ? pos : -1;
  }
  return -1;
}

/**
 * Does the line stop where a value should come (`The admin password for the staging database is`, `Password for the dev database:`)? The
 * label ends at `k`; at most 10 words follow it on a line of at most 240 characters, and the line ends in `is`, `was`, `are`, `:` or `=`
 * (a soft-wrapped sentence: the value is the first word of the next line).
 */
function awaitsValue(text: string, k: number, lineStart: number, end: number): boolean {
  if (end - lineStart > 240 || end >= text.length) return false;
  let e = end;
  while (e > k && (isBlank(text.charCodeAt(e - 1)) || isMark(text.charCodeAt(e - 1)) || text.charCodeAt(e - 1) === 95)) e--;
  if (e <= k) return false;
  const last = text.charCodeAt(e - 1);
  if (last !== 58 && last !== 61) {
    const tail = text.slice(Math.max(k, e - 5), e).toLowerCase();
    if (!/(?:^|[ \t])(?:is|was|are)$/.test(tail)) return false;
  }
  let words = 0;
  for (let i = k; i < e; i++) if (isBlank(text.charCodeAt(i)) && !isBlank(text.charCodeAt(i - 1))) words++;
  return words <= 10;
}

/** The first word of the line right after the one that ends at `end`, when it is a value (a digit or a symbol or letters that look generated, 6 or more characters, not a placeholder): its index, or -1. */
function nextLineFirstWord(text: string, end: number): number {
  if (end >= text.length) return -1;
  const pos = nextLineStart(text, end);
  if (pos >= text.length) return -1;
  const e = lineEndWithin(text, pos, 200);
  let a = pos;
  while (a < e && (isBlank(text.charCodeAt(a)) || isLead(text.charCodeAt(a)))) a++;
  let b = a;
  while (b < e && !isBlank(text.charCodeAt(b))) b++;
  return a < b && standaloneValue(text.slice(a, b), false) ? a : -1;
}

/** The cells of a table row between `a` and `e` as [start, end] pairs, at most `max`. A leading and a trailing `|` are not cells. */
function cellsOf(text: string, a: number, e: number, max: number): [number, number][] {
  const out: [number, number][] = [];
  let s = a;
  while (s < e && isBlank(text.charCodeAt(s))) s++;
  if (text.charCodeAt(s) === 124) s++;
  while (s <= e && out.length < max) {
    let q = s;
    while (q < e && text.charCodeAt(q) !== 124) q++;
    if (q >= e && s >= e) break;
    out.push([s, q]);
    if (q >= e) break;
    s = q + 1;
  }
  return out;
}

function isDelimiterRow(text: string, a: number, e: number): boolean {
  if (e - a > 4096 || e <= a) return false;
  let dashes = 0;
  for (let i = a; i < e; i++) {
    const c = text.charCodeAt(i);
    if (c === 45) dashes++;
    else if (!(c === 124 || c === 58 || isBlank(c))) return false;
  }
  return dashes >= 3;
}

/** A table whose header row holds a label and whose rows below hold a value in that column: the index of the first such row, or -1. Moves `cur.tableSkipUntil` past the rows read. */
function tableHit(text: string, cur: Cursor): number {
  const a = cur.lineStart;
  const e = cur.lineEnd;
  if (a < cur.tableSkipUntil) return -1;
  cur.tableSkipUntil = e + 1; // this line is looked at once, however many labels it holds
  let s = a;
  while (s < e && s - a < MAX_BLANKS * 4 && isBlank(text.charCodeAt(s))) s++;
  if (text.charCodeAt(s) !== 124 || e >= text.length) return -1;
  const dStart = nextLineStart(text, e);
  let dEnd = dStart;
  while (dEnd < text.length && dEnd - dStart <= 4096 && !isBreak(text.charCodeAt(dEnd))) dEnd++;
  if (!isDelimiterRow(text, dStart, dEnd)) return -1;
  const cols: { at: number; tokenColumn: boolean; short: boolean }[] = [];
  const header = cellsOf(text, a, e, TABLE_CELLS + 1);
  for (const [i, [cs, ce]] of header.slice(0, TABLE_CELLS).entries()) {
    if (ce - cs > 400) continue;
    const cell = text.slice(cs, ce);
    const long = LABEL_ONCE.test(cell);
    if (long || SHORT_HEADER.test(cell)) cols.push({ at: i, tokenColumn: /token/i.test(cell), short: !long });
  }
  cur.tableSkipUntil = dEnd;
  if (cols.length === 0) return -1;
  const maxCol = cols[cols.length - 1]!.at;
  const width = header.length; // more than TABLE_CELLS = unknown
  let pos = dEnd < text.length ? nextLineStart(text, dEnd) : text.length;
  for (let row = 0; row < TABLE_ROWS && pos < text.length; row++) {
    const re = lineEndFrom(text, pos);
    let b = pos;
    while (b < re && isBlank(text.charCodeAt(b))) b++;
    if (text.charCodeAt(b) !== 124) break;
    const cells = cellsOf(text, pos, re, Math.max(maxCol + 1, width <= TABLE_CELLS ? width + 4 : 0));
    // a row with more cells than the header: a `|` inside a value split it, so the cells that follow are tried joined as well
    const extra = width <= TABLE_CELLS && cells.length > width ? cells.length - width : 0;
    for (const col of cols) {
      const c = cells[col.at];
      if (c === undefined) continue;
      // a column under `pass`, `pw` or `auth` also holds results and scheme names (`14/14`, `OAuth2`): there a value needs a letter and is not a scheme word
      const value = (from: number, to: number): boolean => {
        if (to - from > 400) return false;
        const cell = text.slice(from, to);
        if (!standaloneValue(cell, col.tokenColumn)) return false;
        return !col.short || (/[A-Za-z]/.test(cell) && !schemeWord(coreOf(cell.trim())));
      };
      if (value(c[0], c[1])) return pos;
      const last = extra > 0 ? cells[col.at + extra] : undefined;
      if (last !== undefined && value(c[0], last[1])) return pos;
    }
    cur.tableSkipUntil = re;
    pos = re < text.length ? nextLineStart(text, re) : text.length;
  }
  return -1;
}

/** Labelled values: `label <sep> value`, a value in the next cell or line, a table column. The first hit (index and rule) or null. */
function labelledHit(text: string): { idx: number; rule: SecretRule } | null {
  if (!ANY_LABEL.test(text)) return null;
  const cur: Cursor = { lineStart: 0, lineEnd: -1, tableSkipUntil: 0 };
  const best = { idx: -1, rule: 'labelled-value' as SecretRule };
  const take = (idx: number, rule: SecretRule): void => {
    if (best.idx < 0 || idx < best.idx) {
      best.idx = idx;
      best.rule = rule;
    }
  };
  LABELS.lastIndex = 0;
  for (let m = LABELS.exec(text); m !== null; m = LABELS.exec(text)) {
    const i = m.index;
    if (best.idx >= 0 && i >= best.idx) break;
    if (i >= cur.lineEnd) {
      cur.lineStart = lineStartBefore(text, i);
      cur.lineEnd = lineEndFrom(text, i);
    }
    const k = i + m[0].length;
    const short = m[1] !== undefined;
    if (short ? shortLabelValue(text, i, k, cur.lineEnd) : inlineValue(text, i, k, cur.lineEnd, m[0].toLowerCase())) {
      take(i, 'labelled-value');
      continue;
    }
    if (!short && labelOnlyLine(text, i, k, cur.lineStart, cur.lineEnd)) {
      const at = nextLineValue(text, cur.lineEnd);
      if (at >= 0) take(at, 'next-line-value');
    } else if (!short && awaitsValue(text, k, cur.lineStart, cur.lineEnd)) {
      const at = nextLineFirstWord(text, cur.lineEnd);
      if (at >= 0) take(at, 'next-line-value');
    }
    const row = tableHit(text, cur);
    if (row >= 0) take(row, 'table-cell');
  }
  return best.idx < 0 ? null : best;
}

/** A JWT: `eyJ` + 10 or more, `.eyJ` + 10 or more, `.` + 10 or more, each part of [A-Za-z0-9_-]. Checked per maximal run of the class, so it is linear. */
function jwtIndex(text: string): number {
  let from = 0;
  for (;;) {
    const d = text.indexOf('.eyJ', from);
    if (d < 0) return -1;
    from = d + 4;
    let r = d;
    while (r > 0 && isBase64Url(text.charCodeAt(r - 1))) r--;
    // the first `eyJ` of the run that is not inside a longer word (a start at the run's own start, or after `_` or `-`)
    let q = text.indexOf('eyJ', r);
    while (q >= 0 && q <= d - 13 && !(q === r || text.charCodeAt(q - 1) === 95 || text.charCodeAt(q - 1) === 45)) q = text.indexOf('eyJ', q + 1);
    if (q < 0 || q > d - 13) continue;
    let e = d + 1;
    while (e < text.length && isBase64Url(text.charCodeAt(e))) e++;
    if (e - (d + 1) < 13 || text.charCodeAt(e) !== 46) continue;
    let t = e + 1;
    while (t < text.length && t - (e + 1) < 10 && isBase64Url(text.charCodeAt(t))) t++;
    if (t - (e + 1) >= 10) return q;
  }
}

/** An authorization header: `Bearer` and 20 or more token characters with a digit, not a placeholder. */
function bearerIndex(text: string): number {
  if (!/bearer/i.test(text)) return -1;
  BEARER.lastIndex = 0;
  for (let m = BEARER.exec(text); m !== null; m = BEARER.exec(text)) {
    const tok = m[1]!;
    if (/[0-9]/.test(tok) && !notAValue(tok, 0, tok.length)) return m.index;
  }
  return -1;
}

/** `Authorization: Basic <base64>` (also `auth: Basic …`): 8 or more base64 characters that are not a plain word (a digit, `=`, `+`, `/`, or both cases after the first letter). */
function basicIndex(text: string): number {
  if (!/basic/i.test(text)) return -1;
  BASIC.lastIndex = 0;
  for (let m = BASIC.exec(text); m !== null; m = BASIC.exec(text)) {
    const tok = m[1]!;
    const rest = tok.slice(1);
    const encoded = /[0-9=+/]/.test(tok) || (/[A-Z]/.test(rest) && /[a-z]/.test(rest));
    if (encoded && !notAValue(tok, 0, tok.length)) return m.index;
  }
  return -1;
}

/** `Cookie: name=value; …` and `Set-Cookie: name=value; Path=/`: a value of 10 or more characters with a letter and a digit, not a placeholder; attributes (Path, Max-Age, …) are not values. At most 8 pairs and 400 characters per header. */
function cookieIndex(text: string): number {
  if (!/cookie/i.test(text)) return -1;
  COOKIE.lastIndex = 0;
  for (let m = COOKIE.exec(text); m !== null; m = COOKIE.exec(text)) {
    let p = m.index + m[0].length;
    const stop = Math.min(text.length, p + 400);
    for (let pair = 0; pair < 8 && p < stop; pair++) {
      while (p < stop && (isBlank(text.charCodeAt(p)) || text.charCodeAt(p) === 59)) p++;
      let q = p;
      while (q < stop && !isBreak(text.charCodeAt(q)) && text.charCodeAt(q) !== 59) q++;
      const part = text.slice(p, q);
      const eq = part.indexOf('=');
      if (eq > 0) {
        const name = part.slice(0, eq).trim().toLowerCase();
        const value = coreOf(part.slice(eq + 1).trim().split(/\s/)[0] ?? '');
        if (!COOKIE_ATTRIBUTES.has(name) && value.length >= 10 && /[0-9]/.test(value) && /[A-Za-z]/.test(value) && !notAValue(value, 0, value.length)) return m.index;
      }
      if (q >= stop || isBreak(text.charCodeAt(q))) break;
      p = q + 1;
    }
  }
  return -1;
}

const EXPORT_WORDS = new Set(['pass', 'pw', 'pwd', 'passwd', 'password', 'passphrase', 'secret', 'token', 'auth']);
/** `export NAME=value` where the name has a pass, secret, token or auth part (`DB_PASS`, `MY_TOKEN`, `AUTH`). Without `export` it is a labelled value (`shortLabelValue`, or the long labels). */
function exportIndex(text: string): number {
  if (!text.includes('export')) return -1;
  EXPORT.lastIndex = 0;
  for (let m = EXPORT.exec(text); m !== null; m = EXPORT.exec(text)) {
    const parts = m[1]!.toLowerCase().split('_');
    if (!parts.some((w) => EXPORT_WORDS.has(w) || w.startsWith('cred'))) continue;
    const p = m.index + m[0].length;
    const v = readValue(text, p, lineEndFrom(text, p), false);
    if (v === null || v.b - v.a < 6 || notAValue(text, v.a, v.b)) continue;
    const core = coreOf(text.slice(v.a, v.b));
    if (/^[/~.]/.test(core) || !/[A-Za-z0-9]/.test(core)) continue; // a path, or nothing
    if (looksLikeProse(core)) continue;
    return m.index;
  }
  return -1;
}

/**
 * `-p value` or `-pvalue` after a database or client command, and `-u user:value` or `--user user:value` after `curl`, on the same line
 * (at most 16 words and 200 characters after the command).
 */
function cliFlagIndex(text: string): number {
  COMMANDS.lastIndex = 0;
  const wordEnd = (from: number, stop: number): number => {
    let q = from;
    while (q < stop && !isBlank(text.charCodeAt(q)) && !isBreak(text.charCodeAt(q))) q++;
    return q;
  };
  const unquote = (s: string): string => s.replace(/^["']+/, '').replace(/["']+$/, '');
  for (let m = COMMANDS.exec(text); m !== null; m = COMMANDS.exec(text)) {
    const curl = m[0].toLowerCase() === 'curl';
    const redis = m[0].toLowerCase() === 'redis-cli';
    // after `docker login -p` and `redis-cli -a` the word IS the password (no database name to mistake it for): a plain word counts
    const docker = /^docker/i.test(m[0]);
    let p = m.index + m[0].length;
    const stop = Math.min(text.length, p + 200);
    for (let words = 0; words < 16; words++) {
      while (p < stop && isBlank(text.charCodeAt(p))) p++;
      const q = wordEnd(p, stop);
      if (q === p) break; // a line break or the end
      const tok = text.slice(p, q);
      if (COMMAND_WORD.test(tok)) break; // that command is its own start
      let next = q;
      while (next < stop && isBlank(text.charCodeAt(next))) next++;
      const nextWord = text.slice(next, wordEnd(next, stop));
      if (curl) {
        // -u user:value, --user user:value, --user=user:value, -uuser:value
        const pair = tok === '-u' || tok === '--user' ? unquote(nextWord) : tok.startsWith('--user=') ? unquote(tok.slice(7)) : tok.length > 2 && tok.startsWith('-u') && tok.charCodeAt(2) !== 45 ? unquote(tok.slice(2)) : '';
        const colon = pair.indexOf(':');
        const v = colon > 0 ? pair.slice(colon + 1) : '';
        if (v.length >= 6 && !notAValue(v, 0, v.length) && /[A-Za-z0-9]/.test(v)) return m.index;
      } else if (tok === '-p' || (tok === '-a' && redis)) {
        // a word after `-p` is as often a database name (`mysql -u root -p mydb`): it needs a digit, a symbol, or letters that look generated
        const v = unquote(nextWord);
        const strong = docker || tok === '-a';
        if (v.length >= 6 && !/^[0-9]{1,5}$/.test(v) && (strong || hasDigitOrSymbol(v) || looksGenerated(v)) && !notAValue(v, 0, v.length) && !(strong && looksLikeProse(v))) return m.index;
      } else if (tok.length > 2 && tok.startsWith('-p') && tok.charCodeAt(2) !== 45) {
        // `-pvalue`: only a password is written glued to the flag (a port is digits)
        const v = unquote(tok.slice(2));
        if (v.length >= 6 && !/^[0-9]+$/.test(v) && !notAValue(v, 0, v.length)) return m.index;
      }
      p = q;
    }
  }
  return -1;
}

// ── rules of round 4 (m3 of the third review): shapes with no label next to the value, written the way this stack writes them ──

/** The end of the line that holds `i`, looked for in at most `max` characters: a rule that starts at every match of a word must not read to the end of a 500 KB line each time. */
function lineEndWithin(text: string, i: number, max: number): number {
  const lim = Math.min(text.length, i + max);
  while (i < lim && !isBreak(text.charCodeAt(i))) i++;
  return i;
}

/** Words that say "a login follows": `Login: neo4j / V`, `default credentials: admin/V`, `account: root/V`. */
const LOGIN_WORDS = /(?<![A-Za-z0-9_])(?:log[ -]?ins?|credentials?|auth(?:entication)?|accounts?|default|sign[ -]?in|user(?:name)?|admin(?:istrator)?)(?![A-Za-z0-9])/gi;

/**
 * `neo4j/V`, `admin / V`: a user name, a slash and a value, after a login word on the same line (`Login:`, `credentials =`, `default is`). The value
 * is one word of 6 or more characters with a digit or a symbol or letters that look generated, that is not a placeholder, a path (no slash in it) or
 * prose. `NEO4J_AUTH=neo4j/V` is the label rule's (`neo4j_auth` is a label).
 */
function loginPairIndex(text: string): number {
  LOGIN_WORDS.lastIndex = 0;
  for (let m = LOGIN_WORDS.exec(text); m !== null; m = LOGIN_WORDS.exec(text)) {
    const stop = lineEndWithin(text, m.index, m[0].length + 120);
    let p = m.index + m[0].length;
    const skipBlanks = (max: number): void => {
      for (let n = 0; n < max && p < stop && (isBlank(text.charCodeAt(p)) || isMark(text.charCodeAt(p))); n++) p++;
    };
    skipBlanks(8);
    const c = text.charCodeAt(p);
    if (c === 58 || c === 61) p++;
    else if (/^is[ \t]/i.test(text.slice(p, p + 3))) p += 2;
    skipBlanks(8);
    // the user name
    const nameStart = p;
    while (p < stop && p - nameStart < 33 && (isWordish(text.charCodeAt(p)))) p++;
    if (p - nameStart < 2 || p - nameStart > 32 || !isLetter(text.charCodeAt(nameStart))) continue;
    skipBlanks(3);
    if (text.charCodeAt(p) !== 47) continue;
    p++;
    skipBlanks(3);
    const a = p;
    while (p < stop && p - a < MAX_TOKEN && !isBlank(text.charCodeAt(p))) p++;
    const core = coreOf(text.slice(a, p));
    if (core.length < 6 || !/[A-Za-z0-9]/.test(core) || PLAIN_PATH.test(core)) continue;
    if (notAValue(text, a, p) || looksLikeProse(core) || PATH_VALUE.test(core)) continue;
    if (hasDigitOrSymbol(core) || looksGenerated(core)) return m.index;
  }
  return -1;
}

/** `neo4j-admin dbms set-initial-password V`: the first word after the command that is not a flag is the password, whatever the label. */
function setInitialPasswordIndex(text: string): number {
  if (!/set-initial-password/i.test(text)) return -1;
  const re = /set-initial-password/gi;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const stop = lineEndWithin(text, m.index, m[0].length + 200);
    let p = m.index + m[0].length;
    for (let words = 0; words < 6; words++) {
      while (p < stop && isBlank(text.charCodeAt(p))) p++;
      let q = p;
      while (q < stop && !isBlank(text.charCodeAt(q))) q++;
      if (q === p) break;
      const tok = text.slice(p, q);
      p = q;
      if (tok.startsWith('-')) continue; // a flag (`--require-password-change`)
      const v = tok.replace(/^["']+/, '').replace(/["']+$/, '');
      // the word after the command IS the password: a plain word counts (a placeholder, a path or prose does not)
      if (v.length >= 6 && /[A-Za-z0-9]/.test(v) && !notAValue(v, 0, v.length) && !looksLikeProse(v)) return m.index;
      break;
    }
  }
  return -1;
}

/** `?key=V`, `&token=V`, `?api_key=V`, `?sig=V`: a query parameter that is a key, 8 to 128 characters of a URL value with a letter and a digit (or letters that look generated), not a placeholder. */
const QUERY_KEY = /[?&](?:api[_-]?key|apikey|access[_-]?key|key|token|access[_-]?token|auth[_-]?token|secret|client[_-]?secret|password|passwd|pwd|sig|signature)=([^\s&#"'<>)\]]{8,128})/gi;
function queryKeyIndex(text: string): number {
  if (!/[?&][A-Za-z_-]{3,14}=/.test(text)) return -1;
  QUERY_KEY.lastIndex = 0;
  for (let m = QUERY_KEY.exec(text); m !== null; m = QUERY_KEY.exec(text)) {
    const v = m[1]!;
    if (((/[0-9]/.test(v) && /[A-Za-z]/.test(v)) || looksGenerated(v)) && !notAValue(v, 0, v.length) && !/^[$%]/.test(v)) return m.index;
  }
  return -1;
}

/** A `.pgpass` line: `host:port:database:user:password` (a port that is digits or `*`, a host with a letter in it or `*`). */
const PGPASS = /^[ \t]*([A-Za-z0-9._*-]{1,64}):([0-9]{1,5}|\*):([^\s:]{1,64}):([^\s:]{1,64}):([^\s]{6,72})[ \t]*\r?$/gm;
function pgpassIndex(text: string): number {
  if (!text.includes(':')) return -1;
  PGPASS.lastIndex = 0;
  for (let m = PGPASS.exec(text); m !== null; m = PGPASS.exec(text)) {
    const host = m[1]!;
    const v = m[5]!;
    if (host !== '*' && !/[A-Za-z]/.test(host)) continue;
    if (!notAValue(v, 0, v.length) && !/^[/~.]/.test(v)) return m.index; // the shape of the line is the label: any word that is not a placeholder is the password
  }
  return -1;
}

/** Name parts that make `X_KEY` a key of a table or a cache, not a credential. */
const NOT_SECRET_KEY = new Set(['public', 'primary', 'foreign', 'sort', 'partition', 'cache', 'hash', 'range', 'route', 'lookup', 'map', 'join', 'shard', 'unique', 'composite', 'index', 'row', 'object', 's3', 'i18n', 'translation', 'idempotency', 'group', 'order', 'record', 'dedupe', 'storage', 'config', 'setting', 'query']);
const KEY_NAME = /(?<![A-Za-z0-9_])((?:[A-Za-z][A-Za-z0-9]{0,23}_){1,4})KEY[ \t]{0,2}[=:][ \t]{0,2}/g;
/** `STRIPE_KEY=V`, `SIGNING_KEY: V`: an environment-style name that ends in `_KEY` (the other credential words are labels already) and a value of 8 or more characters with a digit and a letter (or letters that look generated), not a placeholder, a path, a cache key or prose. */
function keyNameIndex(text: string): number {
  if (!/_KEY/i.test(text)) return -1;
  KEY_NAME.lastIndex = 0;
  for (let m = KEY_NAME.exec(text); m !== null; m = KEY_NAME.exec(text)) {
    const parts = m[1]!.toLowerCase().split('_').filter((x) => x !== '');
    if (parts.some((x) => NOT_SECRET_KEY.has(x))) continue;
    const p = m.index + m[0].length;
    const v = readValue(text, p, lineEndWithin(text, p, MAX_TOKEN + 2), false);
    if (v === null || v.b - v.a < 8 || notAValue(text, v.a, v.b)) continue;
    const core = coreOf(text.slice(v.a, v.b));
    if (/^[/~.]/.test(core) || PLAIN_PATH.test(core) || PLAIN_KEY.test(core) || looksLikeProse(core)) continue;
    if (!((/[0-9]/.test(core) && /[A-Za-z]/.test(core)) || looksGenerated(core))) continue;
    return m.index;
  }
  return -1;
}

/** The first rule that says this text looks like a secret, or null. Pure and linear; the text is never returned. */
export function secretFinding(text: string): SecretFinding | null {
  const nul = text.indexOf('\u0000');
  if (nul >= 0) return { rule: 'binary', line: lineOf(text, nul) };
  const best = { idx: -1, rule: 'binary' as SecretRule };
  const take = (idx: number, rule: SecretRule): void => {
    if (idx >= 0 && (best.idx < 0 || idx < best.idx)) {
      best.idx = idx;
      best.rule = rule;
    }
  };
  take(text.search(PRIVATE_KEY), 'private-key');
  take(text.search(TOKEN_SHAPES), 'token-shape');
  take(jwtIndex(text), 'token-shape');
  if (text.includes('://')) take(text.search(URL_CREDENTIALS), 'url-credentials');
  const l = labelledHit(text);
  if (l !== null) take(l.idx, l.rule);
  take(bearerIndex(text), 'bearer-header');
  take(basicIndex(text), 'basic-header');
  take(cookieIndex(text), 'cookie-header');
  take(exportIndex(text), 'export-value');
  take(cliFlagIndex(text), 'cli-password-flag');
  take(setInitialPasswordIndex(text), 'cli-password-flag');
  take(loginPairIndex(text), 'login-pair');
  take(queryKeyIndex(text), 'query-key');
  take(pgpassIndex(text), 'pgpass-line');
  take(keyNameIndex(text), 'key-name-value');
  return best.idx < 0 ? null : { rule: best.rule, line: lineOf(text, best.idx) };
}

// ───────────────────────── the text the page shows ─────────────────────────

/** The named character references a label or a value can hide in (`password&colon; V`): the few that punctuate a credential. Numeric ones are all decoded. */
const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', colon: ':', lpar: '(', rpar: ')', equals: '=', num: '#', excl: '!', commat: '@', period: '.', comma: ',', semi: ';', sol: '/', lowbar: '_',
  plus: '+', ast: '*', dollar: '$', percnt: '%', quest: '?', lsqb: '[', rsqb: ']', lbrace: '{', rbrace: '}', vert: '|', bsol: '\\', hyphen: '-', Tab: '\t', NewLine: '\n',
};
const REFERENCE = /&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,8}));/g;

/** What a Markdown page draws for the character references in `text`: `&#58;` and `&colon;` are `:`. A reference it does not know stays as written. */
function decodeReferences(text: string): string {
  return text.replace(REFERENCE, (all, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED_REFERENCES[name] ?? all;
    const cp = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
    return cp >= 1 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : all;
  });
}

/**
 * THE ONE JUDGEMENT OF A FILE'S TEXT (m2 of the third review). `text` is what the page draws (`shownText`: the invisible characters are
 * removed, src/lib/shown-text.ts, the same function the page uses) and it is what is served; the net judges it, and also three more copies of
 * it that only add hits: its NFKC form (a fullwidth `ｐａｓｓｗｏｒｄ：` or a no-break space is the plain character), the form with the
 * Markdown backslash escapes removed and the form with the character references decoded (`password&#58; V` is drawn as `password: V`). The first copy that hits gives the rule and the line, counted
 * in that copy. A NUL byte in the file is `binary` and the text is not looked at.
 */
export function gateText(raw: string): { text: string; finding: SecretFinding | null } {
  const nul = raw.indexOf('\u0000');
  if (nul >= 0) return { text: '', finding: { rule: 'binary', line: lineOf(raw, nul) } };
  const text = shownText(raw);
  const own = secretFinding(text);
  if (own !== null) return { text, finding: own };
  const folded = text.normalize('NFKC');
  if (folded !== text) {
    const f = secretFinding(shownText(folded));
    if (f !== null) return { text, finding: f };
  }
  // Markdown draws `API\_KEY=V` as `API_KEY=V`: a backslash before an ASCII punctuation character is not drawn (round 5, m-1)
  if (text.includes('\\')) {
    const plain = shownText(text.replace(/\\([!-/:-@[-`{-~])/g, '$1'));
    if (plain !== text) {
      const f = secretFinding(plain);
      if (f !== null) return { text, finding: f };
    }
  }
  if (text.includes('&')) {
    const decoded = shownText(decodeReferences(text));
    if (decoded !== text) {
      const f = secretFinding(decoded) ?? (decoded.normalize('NFKC') !== decoded ? secretFinding(shownText(decoded.normalize('NFKC'))) : null);
      if (f !== null) return { text, finding: f };
    }
  }
  return { text, finding: null };
}
