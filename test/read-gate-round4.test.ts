// Round 4 of the read gate: the shapes the third review found missed (m3: values with no label next to them, written the way this stack
// writes them) and the ordinary sentences it withheld (m4: `Token: rotated every 24 hours.`). Every shape has hits and near misses, and a
// seeded miss rate; the hostile-time shapes for the new rules are at the end. Every secret is invented.
import { describe, expect, it } from 'vitest';
import { deniedPath, gateText, secretFinding } from '../src/lib/read-gate.ts';

const V = 'Zk3!x9Qm2rTb'; // invented
const rule = (t: string): string | null => secretFinding(t)?.rule ?? null;
const hits = (rows: readonly (readonly [string, string, string])[]): void => {
  for (const [name, text, expected] of rows) expect(rule(text), `${name}: ${text}`).toBe(expected);
};
const nulls = (rows: readonly (readonly [string, string])[]): void => {
  for (const [name, text] of rows) expect(rule(text), `${name}: ${text}`).toBeNull();
};

describe('m3: a user name and a password with a slash', () => {
  it('hits: after an auth word, with or without blanks around the slash', () => {
    hits([
      ['NEO4J_AUTH', `NEO4J_AUTH=neo4j/${V}`, 'labelled-value'],
      ['docker --env', `docker run --env NEO4J_AUTH=neo4j/${V} neo4j:5`, 'labelled-value'],
      ['docker -e', `docker run -e NEO4J_AUTH=neo4j/${V} neo4j:5`, 'labelled-value'],
      ['Login: with blanks', `Login: neo4j / ${V} (dev only)`, 'login-pair'],
      ['Login: no blanks', `Login: admin/${V}`, 'login-pair'],
      ['default credentials (the label rule is first)', `default credentials: neo4j/${V}`, 'labelled-value'],
      ['account is', `The account is root/${V}`, 'login-pair'],
      ['a plain word after the slash that looks generated', 'login: neo4j/xqzvkjwp', 'login-pair'],
    ]);
  });
  it('near misses: paths, placeholders, short values and ordinary slashes', () => {
    nulls([
      ['a path', 'Login: src/lib/auth.ts'],
      ['a path with a word like a value', 'default: docs/authentication.md'],
      ['user/profile', 'The user/profile page shows the account'],
      ['a placeholder', 'Login: neo4j/<your password>'],
      ['a word', 'Login: neo4j / password'],
      ['the known default', 'Login: neo4j/neo4j'],
      ['a short value', 'login: neo4j/abc12'],
      ['credentials in a config path', 'credentials: config/db.yml'],
      ['no auth word', `neo4j/${V}`],
    ]);
  });
});

describe('m3: commands whose argument is the password', () => {
  it('neo4j-admin dbms set-initial-password: the first word that is not a flag', () => {
    hits([
      ['plain', `neo4j-admin dbms set-initial-password ${V}`, 'cli-password-flag'],
      ['with a flag first', `bin/neo4j-admin dbms set-initial-password --require-password-change ${V}`, 'cli-password-flag'],
      ['quoted', `neo4j-admin dbms set-initial-password "${V}"`, 'cli-password-flag'],
      ['a plain word is the password here', 'neo4j-admin dbms set-initial-password hunterhunter', 'cli-password-flag'],
    ]);
    nulls([
      ['placeholder', 'neo4j-admin dbms set-initial-password <password>'],
      ['variable', 'neo4j-admin dbms set-initial-password $NEO4J_PASS'],
      ['nothing', 'neo4j-admin dbms set-initial-password'],
      ['short', 'neo4j-admin dbms set-initial-password abc'],
    ]);
  });
  it('docker login -p and --password, redis-cli -a', () => {
    hits([
      ['docker login -p', `docker login -u admin -p ${V} registry.example.invalid`, 'cli-password-flag'],
      ['docker login -p plain word', 'docker login -u admin -p hunterhunter registry.example.invalid', 'cli-password-flag'],
      ['docker login --password', `docker login -u admin --password ${V} registry.example.invalid`, 'labelled-value'],
      ['redis-cli -a', `redis-cli -h host -a ${V} ping`, 'cli-password-flag'],
      ['redis-cli -a plain word', 'redis-cli -a hunterhunter ping', 'cli-password-flag'],
    ]);
    nulls([
      ['docker run -p is a port', 'docker run -p 8080:80 nginx'],
      ['docker login stdin', 'echo $TOKEN | docker login -u admin --password-stdin registry.example.invalid'],
      ['docker login variable', 'docker login -u admin -p $REGISTRY_PASSWORD registry.example.invalid'],
      ['redis-cli port', 'redis-cli -p 6379 ping'],
      ['redis-cli variable', 'redis-cli -a $REDIS_PW ping'],
      ['redis-cli with no password', 'redis-cli -h host ping'],
    ]);
  });
});

describe('m3: SQL', () => {
  it('SET PASSWORD, WITH PASSWORD, IDENTIFIED BY and PASSWORD(...) with a quoted value', () => {
    hits([
      ['alter user', `ALTER USER neo4j SET PASSWORD '${V}'`, 'labelled-value'],
      ['create user', `CREATE USER app WITH PASSWORD '${V}' CHANGE NOT REQUIRED`, 'labelled-value'],
      ['identified by', `CREATE USER 'app'@'%' IDENTIFIED BY '${V}';`, 'labelled-value'],
      ['identified by, a plain word', "CREATE USER 'app'@'%' IDENTIFIED BY 'hunterhunter';", 'labelled-value'],
      ['set password, a plain word', "ALTER USER neo4j SET PASSWORD 'hunterhunter'", 'labelled-value'],
      ['password()', `SET PASSWORD FOR 'app'@'%' = PASSWORD('${V}');`, 'labelled-value'],
      ['changePassword', `CALL dbms.security.changePassword('${V}')`, 'labelled-value'],
      ['double quotes', `ALTER USER neo4j SET PASSWORD "${V}"`, 'labelled-value'],
    ]);
    nulls([
      ['a parameter', 'ALTER USER neo4j SET PASSWORD $password'],
      ['a question mark', 'ALTER USER neo4j SET PASSWORD ?'],
      ['a placeholder', "CREATE USER app IDENTIFIED BY '<password>';"],
      ['a variable in quotes', "SET PASSWORD '$PASSWORD'"],
      ['a quoted word in prose', "the 'password' column holds a hash"],
      ['a prompt', 'getpass("Password: ")'],
      ['a name in a call', 'get_secret("db_password_file")'],
    ]);
  });
});

describe('m3: .pgpass, query strings and environment names', () => {
  it('a .pgpass line: host:port:database:user:password', () => {
    hits([
      ['plain', `localhost:5432:appdb:app:${V}`, 'pgpass-line'],
      ['wildcards', `*:*:*:app:${V}`, 'pgpass-line'],
      ['a plain word is the password here', 'db.example.invalid:5432:appdb:app:hunterhunter', 'pgpass-line'],
    ]);
    nulls([
      ['a time', '12:30:45:ab:cdefghij'],
      ['no port', 'localhost:db:appdb:app:hunterhunter'],
      ['a placeholder', 'localhost:5432:appdb:app:<password>'],
      ['a short value', 'localhost:5432:appdb:app:abc'],
      ['a prose line', 'Note: see the list: a, b, c, d and e'],
    ]);
  });
  it('?key=, &token=, ?api_key=, ?sig= in a URL', () => {
    hits([
      ['key', `curl "https://maps.example.invalid/api?key=Qm2rTb9x4Kd7Lw&x=1"`, 'query-key'],
      ['token', 'GET https://api.example.invalid/v1/items?page=2&token=k8Hs2pLw9Dq4xN7v', 'query-key'],
      ['api_key', 'https://api.example.invalid/v1?api_key=k8Hs2pLw9Dq4xN7v', 'query-key'],
      ['sig', 'https://files.example.invalid/a.png?sig=k8Hs2pLw9Dq4xN7v', 'query-key'],
      ['letters only that look generated', 'https://maps.example.invalid/api?key=xqzvkjwpbnrt', 'query-key'],
    ]);
    nulls([
      ['a word', 'https://maps.example.invalid/api?key=value'],
      ['a variable', 'https://maps.example.invalid/api?key=${API_KEY}'],
      ['a short value', 'https://maps.example.invalid/api?key=abc123'],
      ['another parameter', 'https://example.invalid/list?sort=name_asc&page=12'],
      ['a word value', 'https://example.invalid/list?key=refreshing'],
    ]);
  });
  it('NAME_KEY=value: an environment-style name that ends in _KEY (the _SECRET, _TOKEN and _PASS names are labels already)', () => {
    hits([
      ['STRIPE_KEY', 'STRIPE_KEY=Qm2rTb9x4Kd7Lw', 'key-name-value'],
      ['yaml', 'SIGNING_KEY: Qm2rTb9x4Kd7Lw', 'key-name-value'],
      ['export', 'export ADMIN_KEY=Qm2rTb9x4Kd7Lw', 'key-name-value'],
      ['letters only that look generated', 'DEPLOY_KEY=xqzvkjwpbnrt', 'key-name-value'],
      ['SERVICE_SECRET', `SERVICE_SECRET=${V}`, 'labelled-value'],
      ['SERVICE_TOKEN', `SERVICE_TOKEN=${V}`, 'labelled-value'],
    ]);
    nulls([
      ['public key', 'PUBLIC_KEY=ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7'],
      ['primary key', 'PRIMARY_KEY=user_id_2026'],
      ['cache key', 'CACHE_KEY=user:123456'],
      ['s3 object', 'S3_KEY=docs/readme.md'],
      ['a placeholder', 'STRIPE_KEY=$STRIPE_KEY'],
      ['a word', 'SORT_KEY=ascending'],
      ['no underscore', 'monkey=Qm2rTb9x4Kd7Lw'],
    ]);
  });
});

describe('m3: a value on the next line, in an HTML cell, and after "is"', () => {
  it('a soft-wrapped sentence: the line stops where the value should be, the value starts the next line', () => {
    hits([
      ['is', `The admin password for the staging database is\n${V} and nothing else.`, 'next-line-value'],
      ['colon', `Password for the dev database:\n${V}`, 'next-line-value'],
      ['was', `the password was\n${V}`, 'next-line-value'],
    ]);
    nulls([
      ['a word', 'The admin password is\nrequired for every login'],
      ['a sentence', 'The password for the staging database is\nstored hashed in the graph.'],
      ['nothing', 'Password for the dev database:\nsee the keychain'],
      ['a long sentence on the first line', `${'The password for the staging database and everything around it is described in the notes '.repeat(4)}is\n${V}`],
    ]);
  });
  it('HTML cells: the value is in the cell after the label cell', () => {
    hits([
      ['td td', `<tr><td>password</td><td>${V}</td></tr>`, 'labelled-value'],
      ['th, td on the next lines', `<tr>\n<th>Password</th>\n<td>${V}</td>\n</tr>`, 'labelled-value'],
      ['td with a colon', `<td>Password:</td><td>${V}</td>`, 'labelled-value'],
      ['td with attributes', `<tr><td class="k">password</td><td class="v">${V}</td></tr>`, 'labelled-value'],
    ]);
    nulls([
      ['hashed', '<tr><td>password</td><td>hashed</td></tr>'],
      ['required', '<tr><td>password</td><td>required</td></tr>'],
      ['a short value', '<tr><td>password</td><td>Zk3x</td></tr>'],
      ['a name column', '<tr><td>name</td><td>Zk3!x9Qm2rTb</td></tr>'],
    ]);
  });
  it('"The password is V": letters and digits, and letters that look generated; ordinary sentences are not', () => {
    hits([
      ['letters and digits', 'The password is Zk3x9Qm2rTb', 'labelled-value'],
      ['letters that look generated', 'The password is kQzPmWxa', 'labelled-value'],
      ['lower case letters that look generated', 'the admin password is xqzvkjwpbnrt and it must be rotated', 'labelled-value'],
    ]);
    nulls([
      ['refreshed', 'The token is refreshed before it expires.'],
      ['stored', 'The password is stored hashed in the graph.'],
      ['managed', 'The secret is managed by the keychain'],
      ['kept', 'The credentials are kept in the operating system store.'],
    ]);
  });
});

// m4: the lines of the review (97 ordinary lines about tokens, passwords and secrets, no value anywhere) and a second set written before the rule (the rule was adjusted on it afterwards, so it is not an independent check)
const ORDINARY = [
  'Password: hashed with argon2id before it is stored.', 'Passwords: hashed, never stored in clear.', 'Token: rotated every 24 hours.', 'Tokens: expire after one hour.',
  'Secret: managed by the keychain.', 'Secrets: encrypted at rest.', 'Credentials: supplied by the user at start.', 'Credential: stored in the OS keychain.',
  '- **Token**: short-lived, scoped to one repository.', 'API key: issued per developer.', 'Auth: delegated to the gateway.', 'Authentication: handled upstream',
  'The secret: nobody else can read it.', 'Open question: where does the token live?', 'Decision: the token is stored in the keychain.',
  'Note on the password: Always ask the user first.', 'Risk: password reuse across services.', 'Risk: token leakage through logs.',
  'Mitigation: tokens are short-lived.', 'Problem: secrets leak into logs.', 'Option A: password manager.', 'Option B: hardware token.',
  'Idea: password-less login.', 'Summary: the secret handling is unchanged.', 'Status: secret rotation pending', 'Owner: secret-store team',
  'password_file: /run/secrets/db', 'Passwords: see below', 'Secret handling: see section 4', 'Token handling: see section 4.',
  'Token lifetime: 15 minutes', 'Password length: 16 characters', 'Token types: access, refresh',
  // a second set, written before the rule, with and without a period
  'Token: refreshed silently before it expires.', 'Token: stored in memory only.', 'Tokens: validated on every request.', 'Password: checked against the stored hash.',
  'Passwords: never logged, never sent back.', 'Secret: loaded from the keychain at start.', 'Secrets: injected by the launcher.', 'Credential: created once per device.',
  'Credentials: kept in the operating system store.', 'API key: read from the environment.', 'API keys: scoped per project.', 'Passphrase: entered by the owner at start.',
  'Token: expires after thirty minutes.', 'Token: rotated on every login.', '- Token: sent in a header, never in the URL.', '- Password: asked once, then forgotten.',
  '* Secret: written to the keychain.', '**Token**: used for the phone pairing.', 'A secret: something only the owner knows.', 'Use of tokens: limited to the phone.',
  'token: refresh before expiry.', 'tokens: opaque, random and short-lived.', 'credentials: managed outside the repository.', 'Refresh token: exchanged for a new one.',
  'Pairing token: valid for five minutes.', 'Bearer token: sent with every call.', 'Session token: kept in a cookie.', 'Password hashing: argon2id with a salt.',
  'Without a token: nothing is shown.', 'Because tokens: expire, we refresh them.', 'Token: without the prefix it is rejected.', 'Authorization: delegated to the gateway.',
  'api key: rotated quarterly', 'Token: rotated every day', 'API key: created by hand', 'Credentials: shared between agents',
];
// what the net still withholds and must keep withholding (a one-word value, an identifier, a sentence whose first word could be a value)
const STILL_FIRES = ['token: see-below', 'credentials: include', 'secret: rotate-quarterly', 'Passphrase: Diceware, six words', 'api key: rotated', 'Password: minimum 12 characters.', 'Both tokens: access and refresh.' /* the price of the closed list: withheld prose */];

describe('m4: a label and a sentence of ordinary words is prose', () => {
  it('none of the ordinary lines is withheld', () => {
    for (const t of ORDINARY) expect(rule(t), t).toBeNull();
  });
  it('a sentence with no period and no function word, and a one-word value, still fire (listed so a change shows)', () => {
    for (const t of STILL_FIRES) expect(rule(t), t).toBe('labelled-value');
  });
  it('a value is still a value: a digit or a symbol, a quote, a passphrase with no period, a plain word, a generated word', () => {
    hits([
      ['digit', 'Password: hunter22 for the dev database.', 'labelled-value'],
      ['symbol', `Token: ${V} (dev only).`, 'labelled-value'],
      ['a generated word and a sentence', 'Password: xqzvkjwpbnrt for the dev database.', 'labelled-value'],
      ['a quoted passphrase with a period', 'Password: "window garden silver pocket".', 'labelled-value'],
      ['a passphrase, no period', 'password: window garden silver pocket', 'labelled-value'],
      ['a plain word', 'password: elephant', 'labelled-value'],
      ['a plain word and a period', 'Password: elephant.', 'labelled-value'],
      ['a sentence that names a value', 'Password: Zk3x9Qm2rTb, used by the dev database.', 'labelled-value'],
    ]);
  });
  it('M-B (round 5): a first word that could be a value is a value whatever follows it: the dev password followed by an explanation is withheld', () => {
    for (const t of [
      'Password: acmedev for the local database.', 'Password: tracker for the test database.', 'Password: letmein is the dev one.', 'Password: Mellon is the word.', 'Password: dragonfly, same as before.',
      'Token: abcdefgh is the old one.', 'Secret: swordfish and nothing else.', 'password: qwerty for all of them.', 'The dev password: graphdev on every box.', 'Password: sunshine (the same as staging).',
      'Password: hunter is the admin one.', 'DB password: neotest, user is neo4j.', 'password = devonly for the container.', 'API key: testkey for the sandbox.', '- **Password**: localdev for the docker database.',
      'neo4j password: testtest for the throwaway container.', 'Password: because', 'password: please', 'Password: Otherwise!', 'Password: acmedev', 'Password: acmedev.',
    ]) expect(rule(t), t).toBe('labelled-value');
  });
  it('M-B: the first word is a function word or a verb of the closed list, and something follows: prose', () => {
    for (const t of ['Token: rotated every 24 hours.', 'Password: hashed with argon2id before it is stored.', 'Secret: managed by the keychain.', 'Credentials: supplied by the user at start.', 'API key: issued per developer.', 'Password: required for every login', 'Token: expired after one hour', 'Secret: without the keychain nothing works', 'Password: stored in the keychain']) expect(rule(t), t).toBeNull();
    expect(rule('Password: rotated'), 'a verb alone is the value').toBe('labelled-value');
  });
  it('LEFT, on purpose (the module comment names it): a passphrase whose first word has fewer than 6 letters', () => {
    expect(rule('Password: maple river by candle.')).toBeNull();
  });
});

// seeded miss rates of the new shapes (the review's generator, seed 20261229): letters and digits and all printable characters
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
const url = (p: string): string => p.replace(/[\s&#"'<>)\]]/g, 'x'); // what a URL value can hold
const FORMS: Record<string, (p: string) => string> = {
  'Login: neo4j / P': (p) => `Login: neo4j / ${p.replace(/\s/g, '')}`,
  'set-initial-password P': (p) => `neo4j-admin dbms set-initial-password ${p.replace(/\s/g, '')}`,
  "SET PASSWORD 'P'": (p) => `ALTER USER neo4j SET PASSWORD '${p.replace(/['\s]/g, '')}'`,
  "IDENTIFIED BY 'P'": (p) => `CREATE USER 'app'@'%' IDENTIFIED BY '${p.replace(/['\s]/g, '')}';`,
  'docker login -p P': (p) => `docker login -u admin -p ${p.replace(/\s/g, '')} registry.example.invalid`,
  'redis-cli -a P': (p) => `redis-cli -h host -a ${p.replace(/\s/g, '')} ping`,
  '.pgpass': (p) => `localhost:5432:appdb:app:${p.replace(/[\s:]/g, '')}`,
  '?key=P': (p) => `curl "https://maps.example.invalid/api?key=${url(p)}&x=1"`,
  'STRIPE_KEY=P': (p) => `STRIPE_KEY=${p.replace(/\s/g, '')}`,
  'soft-wrapped': (p) => `The admin password for the staging database is\n${p.replace(/\s/g, '')} and nothing else.`,
  '<td>': (p) => `<tr><td>password</td><td>${p.replace(/[\s<]/g, '')}</td></tr>`,
  'The password is P': (p) => `The password is ${p.replace(/\s/g, '')} and it must be rotated.`,
};
function missRate(alphabet: string, length: number, form: (p: string) => string, n = 1500): number {
  const rnd = seeded(20261229);
  let miss = 0;
  for (let i = 0; i < n; i++) {
    let p = '';
    for (let k = 0; k < length; k++) p += alphabet[Math.floor(rnd() * alphabet.length)];
    if (secretFinding(form(p)) === null) miss++;
  }
  if (process.env['R4_RATES']) console.info(`RATE ${length} ${alphabet.length} ${form('P').slice(0, 40).replace(/\n/g, ' ')} ${((100 * miss) / n).toFixed(2)}`);
  return (100 * miss) / n;
}
// the ceilings are the measured rates (round 4) with a little room; the standalone positions (a table cell, a line, `-p`) cannot tell a value from a word without a digit or a symbol
const CEILING: Record<string, [number, number]> = {
  // [all 94 printable x 16, letters and digits x 16]
  'Login: neo4j / P': [2, 1], 'set-initial-password P': [3, 1], "SET PASSWORD 'P'": [1, 1], "IDENTIFIED BY 'P'": [1, 1], 'docker login -p P': [1, 1], 'redis-cli -a P': [1, 1],
  '.pgpass': [5, 1], '?key=P': [6, 1], 'STRIPE_KEY=P': [9, 1], 'soft-wrapped': [2, 1], '<td>': [2, 1], 'The password is P': [2, 1],
};
describe('m3: seeded miss rates of the new shapes (1,500 values each)', () => {
  for (const [form, [printable, alnum]] of Object.entries(CEILING)) {
    it(`${form}: all 94 printable x 16 at most ${printable} %, letters and digits x 16 at most ${alnum} %`, () => {
      expect(missRate(PRINTABLE, 16, FORMS[form]!), 'printable 16').toBeLessThanOrEqual(printable);
      expect(missRate(ALNUM, 16, FORMS[form]!), 'alnum 16').toBeLessThanOrEqual(alnum);
    });
  }
  it('"The password is P" for letters and digits x 8: at most 3 % (it was 24 %)', () => {
    expect(missRate(ALNUM, 8, FORMS['The password is P']!)).toBeLessThanOrEqual(3);
  });
});

describe('what the net judges after the page text is folded: gateText', () => {
  it('the new shapes inside a text with invisible characters and compatibility forms are still found', () => {
    for (const t of [`Login: neo4j / ${V}`, `pass​word for the staging database is\n${V}`, `Ｌｏｇｉｎ: neo4j/${V}`]) expect(gateText(t).finding, JSON.stringify(t)).not.toBeNull();
  });
});

// ── time: each new rule is linear (four times the text, under eight times the time, or under a quarter of a second) ──
describe('hostile input costs linear time for the new rules', () => {
  let N = 128 * 1024;
  const rep = (s: string): string => s.repeat(Math.ceil(N / s.length)).slice(0, N);
  const shapes = (): Record<string, string> => ({
    'login words on one line': rep('login: a/ '),
    'login word and a long name': rep(`login: ${'a'.repeat(40)}/`),
    'auth and blanks': rep(`auth:${' '.repeat(64)}`),
    'login pair that is a path': rep('login: neo4j/src-lib-auth '),
    'set-initial-password repeated': rep('set-initial-password '),
    'set-initial-password flags': rep(`set-initial-password ${'-a '.repeat(10)}`),
    'query: ?key= repeated': rep('?key='),
    'query: a value of 128 characters': rep(`?key=${'a'.repeat(127)} `),
    'query: ?x= on every word': rep('?abcdefghijklmn='),
    'pgpass: colons': rep('a:1:b:c:'),
    'pgpass: a long line': `a:1:b:c:${rep('x')}`,
    'pgpass: host like lines': rep('localhost:5432:db:user:\n'),
    'key name: underscores': rep('a_a_a_a_a_'),
    'key name: _KEY= repeated': rep('A_KEY='),
    'key name: a long value': `A_KEY=${rep('a')}`,
    'html cells: label and open cells': rep('<td>password</td><td>'),
    'html cells: label and a lot of blanks': rep(`password</td>${' '.repeat(60)}<td>`),
    'html cells: tags only': rep('</td><td>'),
    'soft wrap: label lines ending in is': rep('the password is\n'),
    'soft wrap: label then a long line': `the password is\n${rep('a')}`,
    'soft wrap: label lines and long words': rep(`password for ${'a '.repeat(10)}is\n${'b'.repeat(190)}\n`),
    'identified by repeated': rep('identified by '),
    'quoted values: password and a quote': rep("password 'a"),
    'quoted values: set password': rep("set password 'abcdefg' "),
    'sentence: label and words': rep('token: rotated every day and week. '),
    'sentence: one long line of words': `token: ${rep('word ')}.`,
    'sentence: many labels on one line': rep('token: rotated by the day. '),
    'is: label and is': rep('password is rotated by the day. '),
    'redis -a repeated': rep('redis-cli -a '),
    'docker login repeated': rep('docker login -p '),
  });
  const SMALL = shapes();
  N = 512 * 1024;
  const LARGE = shapes();
  const best = (text: string): number => {
    secretFinding(text);
    let min = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      secretFinding(text);
      min = Math.min(min, performance.now() - t0);
    }
    return min;
  };
  for (const name of Object.keys(SMALL)) {
    it(name, () => {
      expect(LARGE[name]!.length).toBeGreaterThanOrEqual(3.9 * SMALL[name]!.length);
      const t1 = best(SMALL[name]!);
      const t4 = best(LARGE[name]!);
      expect(t4, `${t1.toFixed(2)} ms for ${SMALL[name]!.length} characters, ${t4.toFixed(2)} ms for ${LARGE[name]!.length}`).toBeLessThan(Math.max(250, 8 * t1));
    });
  }
});

describe('m-8 (round 5): the deny list by rule: a part of the name is `secret` or `secrets`, or `.env` is a part of it', () => {
  it('denied (the NAME OF A FILE): secret_key.txt, my-secrets.txt, secrets2.txt, mysecrets.txt, secretkey.txt, tokens.txt, creds.txt, private-key.txt, env.prod, htpasswd, prod.env.txt', () => {
    for (const p of ['docs/research/x/secret_key.txt', 'docs/research/secrets2.txt', 'docs/research/mysecrets.txt', 'docs/research/secretkey.txt', 'docs/research/tokens.txt', 'docs/research/creds.txt', 'docs/research/private-key.txt', 'docs/research/env.prod', 'docs/research/htpasswd', 'docs/research/x/passwd', 'docs/research/api_keys.txt', 'docs/research/my-secrets.txt', 'docs/research/db.secret.txt', 'docs/research/prod.env.txt', 'docs/research/Secret Notes.txt', 'docs/research/secrets.md']) expect(deniedPath(p), p).not.toBeNull();
  });
  it('near misses stay readable: secretary.md, environment.md, secretion-notes.md, env-vars.md, an ordinary topic', () => {
    for (const p of ['docs/research/secretary.md', 'docs/research/environment.md', 'docs/research/secretion-notes.md', 'docs/research/env-vars.md', 'docs/research/envelope.md', 'docs/research/x/client-secrets-rotation.md', 'docs/research/layouts/README.md', 'docs/research/password-managers/README.md']) expect(deniedPath(p), p).toBeNull();
  });
});

describe('N-2 (round 6): the word rule is for the name of a FILE, not for a topic folder or a Markdown note', () => {
  it('topic folders and servable notes stay readable: the net judges their text', () => {
    for (const p of ['docs/research/client-secrets-rotation/README.md', 'docs/research/secret-storage/README.md', 'docs/research/secrets-management/README.md', 'docs/research/github-secrets/README.md', 'docs/research/secret_scanning/README.md', 'docs/research/k8s.secrets-notes/README.md', 'docs/research/x/app.env.ts', 'docs/research/x/local.env.json', 'docs/research/tokens.md', 'docs/research/private-keys-explained.md', 'docs/research/x/secret-key.md', 'docs/research/keys-and-values.txt', 'docs/research/tokenizer.txt', 'docs/research/passwords-in-practice/README.md'.replace('passwords', 'rotations')]) expect(deniedPath(p), p).toBeNull();
  });
  it('exact folder names stay denied: secrets/, .env*, docker/', () => {
    for (const p of ['docs/research/secrets/README.md', 'docs/research/.env/README.md', 'docs/research/docker/README.md']) expect(deniedPath(p), p).not.toBeNull();
  });
});

describe('N-1 (round 6): a listed verb or function word first, and a value later on the line', () => {
  it('hits: the value is named after the verb', () => {
    for (const t of ['Password: changed to Qm7xK2pL9vRt', 'Token: rotated, now Qm7xK2pL9vRt', 'Token: issued Qm7xK2pL9vRt on Monday.', '- **Password**: changed to Tr0ub4dor&3x', 'Password: shared: Qm7xK2pL9vRt', 'Password: expires Qm7xK2pL9vRt', 'Password: refresh Qm7xK2pL9vRt', 'Password: Changed Qm7xK2pL9vRt', 'Password: always Qm7xK2pL9vRt', 'Password: because Qm7xK2pL9vRt', 'Password: please use xqzvkjwpbntr']) expect(rule(t), t).toBe('labelled-value');
  });
  it('near misses stay shown: ordinary sentences, including a word like argon2id', () => {
    for (const t of ['Password: rotated every week.', 'Token: stored in the keychain.', 'Password: required for the local database.', 'Token: rotated every 24 hours.', 'Password: hashed with argon2id before it is stored.', 'Secret: managed by the keychain.']) expect(rule(t), t).toBeNull();
  });
});
