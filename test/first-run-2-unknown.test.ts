// I-145 number 7: an unknown command is one line with the three closest commands; an unknown settings key is refused with the closest known key.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, unknownSettingsProblem, SETTING_KEYS } from '../src/config.ts';
import { closestWords, commandWords, editDistance, unknownCommandText } from '../src/cli/help.ts';
import { cli } from './cli-run.ts';
import { tmp } from './helpers.ts';

describe('an unknown command', () => {
  it('prints one line with the three closest commands and where the help is, not the help, rc 64', async () => {
    const home = tmp('first-unknown-');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'dragsilk.config.json'), '{}');
    const r = await cli(['stagee'], { DRAGSILK_HOME: home });
    expect(r.code).toBe(64);
    expect(r.out).toBe('');
    expect(r.err.trim().split('\n')).toHaveLength(1);
    expect(r.err).toMatch(/^dragsilk: unknown command "stagee"\. Closest: stage, [a-z-]+, [a-z-]+\. Run `dragsilk help` for the list\.$/m);
  });
  it('the closest words: a typo finds its command first; at most three; never an owner-only command', async () => {
    const help = (await cli(['help'])).out;
    expect(unknownCommandText(help, 'docter')).toMatch(/Closest: doctor, /);
    expect(closestWords('clam', ['claim', 'stage', 'note', 'check'])).toEqual(['claim', 'stage', 'note']);
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(commandWords(help).length).toBeGreaterThan(40);
    expect(unknownCommandText(help, 'migrat')).not.toContain('migrate');
  });
});

describe('an unknown settings key', () => {
  it('is refused with the key and the closest known key', () => {
    expect(SETTING_KEYS).toContain('sync_interval_seconds');
    expect(unknownSettingsProblem({ sync_intervall_seconds: 30 }, '/h/dragsilk.config.json')).toBe(
      'the settings file /h/dragsilk.config.json is not valid: unknown setting "sync_intervall_seconds", did you mean "sync_interval_seconds"? To keep your own data in the file, start the key with "x-".',
    );
    expect(unknownSettingsProblem({ prot: 4601 }, 'f')).toMatch(/unknown setting "prot", did you mean "port"\?/);
    expect(unknownSettingsProblem({ zzzzzzzzzzzzzz: 1, port: 4600 }, 'f')).toMatch(/unknown setting "zzzzzzzzzzzzzz" \(the settings are listed in docs\/settings\.md\)/);
  });
  it('a key that starts with x- is yours; a file with only known keys is fine; loadConfig refuses and accepts accordingly', () => {
    expect(unknownSettingsProblem({ 'x-note': 'mine', port: 4601, next_w: 1 }, 'f')).toBeNull();
    const dir = tmp('first-settings-unknown-');
    writeFileSync(join(dir, 'ok.json'), JSON.stringify({ port: 4602, 'x-owner': { a: 1 } }));
    expect(loadConfig(join(dir, 'ok.json'))).toMatchObject({ port: 4602 });
    writeFileSync(join(dir, 'typo.json'), JSON.stringify({ port: 4602, backup_dirr: '/x' }));
    expect(() => loadConfig(join(dir, 'typo.json'))).toThrow(/unknown setting "backup_dirr", did you mean "backup_dir"\?/);
  });
});
