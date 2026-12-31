// The refusals of names an installation used before a rename (src/renamed.ts), with made-up old names: the mechanism, not this installation's
// own list (that one is tested where it lives, outside the public tree).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { oldHomeProblem, oldSecretsProblem, oldSettingsProblem, oldVariableProblem, parseRenamed, recordContainerOk, recordProjectOk, renamed, type Renamed } from '../src/renamed.ts';

const made: string[] = [];
const dir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-renamed-'));
  made.push(d);
  return d;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const OLD: Renamed = {
  format: 1,
  variable_prefix: 'OLDNAME_',
  settings_file: 'oldname.config.json',
  home_folder: '.oldname',
  secret_files: [{ old: 'oldname-auth', new: 'dragsilk-neo4j-auth' }],
  container_prefixes: ['oldname-'],
  project_names: ['oldname'],
  containers: ['oldname-db'],
};

describe('renamed.json: the old names of an installation', () => {
  it('is parsed strictly: a damaged or unknown-key file is a refusal naming the file, never a silent skip', () => {
    expect(parseRenamed(JSON.stringify(OLD), '/code/renamed.json')).toEqual(OLD);
    expect(() => parseRenamed('{', '/code/renamed.json')).toThrow(/\/code\/renamed\.json is not valid JSON/);
    expect(() => parseRenamed(JSON.stringify({ ...OLD, extra: 1 }), '/code/renamed.json')).toThrow(/is not a valid list of old names/);
    expect(() => parseRenamed(JSON.stringify({ ...OLD, variable_prefix: 'no_underscore' }), '/code/renamed.json')).toThrow(/variable_prefix/);
    const d = dir();
    writeFileSync(join(d, 'renamed.json'), '[]');
    expect(() => renamed(d)).toThrow(/renamed\.json is not a valid list/);
    expect(renamed(dir())).toBeNull(); // no file: nothing is refused
  });
  it('an old variable that is set is one line naming the new variable; none, or no file, is no refusal', () => {
    expect(oldVariableProblem({ OLDNAME_HOME: '/x' }, OLD)).toBe('OLDNAME_HOME is no longer read: the product was renamed. Use DRAGSILK_HOME instead. Change it where it is set (a shell profile, a wrapper, a launcher).');
    expect(oldVariableProblem({ OLDNAME_URL: 'u', OLDNAME_BY: 'b' }, OLD)).toMatch(/^OLDNAME_BY is no longer read.*\(also: OLDNAME_URL\)/);
    expect(oldVariableProblem({ DRAGSILK_HOME: '/x', PATH: '/bin' }, OLD)).toBeNull();
    expect(oldVariableProblem({ OLDNAME_HOME: '/x' }, null)).toBeNull();
  });
  it('an old settings file, an old default home and an old password file with no new one each say to move it', () => {
    const home = dir();
    writeFileSync(join(home, 'oldname.config.json'), '{}');
    expect(oldSettingsProblem(home, join(home, 'dragsilk.config.json'), false, OLD)).toBe(`${join(home, 'oldname.config.json')} was renamed: move it to ${join(home, 'dragsilk.config.json')} (same content).`);
    writeFileSync(join(home, 'dragsilk.config.json'), '{}');
    expect(oldSettingsProblem(home, join(home, 'dragsilk.config.json'), false, OLD)).toBeNull();
    const user = dir();
    mkdirSync(join(user, '.oldname'));
    expect(oldHomeProblem(join(user, '.dragsilk'), true, user, OLD)).toMatch(/does not exist, but .*\.oldname does: the product was renamed/);
    expect(oldHomeProblem(join(user, '.dragsilk'), false, user, OLD)).toBeNull(); // a named home is the user's choice
    const secrets = dir();
    writeFileSync(join(secrets, 'oldname-auth'), 'x');
    expect(oldSecretsProblem(secrets, OLD)).toMatch(/oldname-auth was renamed: move it to .*dragsilk-neo4j-auth \(never open it; same file\)\. Nothing was touched\./);
    writeFileSync(join(secrets, 'dragsilk-neo4j-auth'), 'x');
    expect(oldSecretsProblem(secrets, OLD)).toBeNull();
  });
  it('an adoption record keeps the prefix rule: the new prefix, or an old one of this installation; never any name at all', () => {
    expect(recordContainerOk('dragsilk-neo4j', null)).toBe(true);
    expect(recordContainerOk('oldname-db', null)).toBe(false);
    expect(recordContainerOk('oldname-db', OLD)).toBe(true);
    expect(recordContainerOk('postgres', OLD)).toBe(false);
    expect(recordContainerOk('dragsilk-', OLD)).toBe(false);
    expect(recordProjectOk('dragsilk', null)).toBe(true);
    expect(recordProjectOk('oldname', null)).toBe(false);
    expect(recordProjectOk('oldname', OLD)).toBe(true);
  });
});
