// I-145 number 4: a script that opens the database itself prints one plain line and the command that starts it, never the driver's text.
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DB_DOWN_LINE, failureText } from '../src/db/driver.ts';
import { ROOT, tmp } from './helpers.ts';
import { systemPort } from './ports.ts';

const script = (name: string, args: string[], env: Record<string, string>): Promise<{ code: number; out: string; err: string }> =>
  new Promise((ok) => {
    execFile(process.execPath, [join(ROOT, 'scripts', name), ...args], { env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf8', timeout: 90_000 }, (err, out, errText) => {
      ok({ code: err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1, out, err: errText });
    });
  });

describe('a script with the database down', () => {
  it('failureText gives the plain line for a driver error and the message for any other', () => {
    expect(failureText(Object.assign(new Error('Failed to connect to server. Please ensure that your database is listening (Neo4j 4.0)'), { code: 'ServiceUnavailable' }))).toBe(DB_DOWN_LINE);
    expect(failureText(new Error('something else'))).toBe('something else');
    expect(DB_DOWN_LINE).toContain('pnpm bootstrap');
  });

  it('pnpm sample:remove with nothing listening: rc 1, one line, the command that starts the database, no driver text', async () => {
    const home = tmp('first-db-down-');
    mkdirSync(join(home, '.secrets'), { recursive: true });
    writeFileSync(join(home, '.secrets', 'dragsilk-neo4j-auth'), 'neo4j/not-a-real-password', { mode: 0o600 });
    writeFileSync(join(home, 'dragsilk.config.json'), JSON.stringify({ next_w: 1 }));
    const port = await systemPort();
    const r = await script('sample.ts', ['remove'], { DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: `bolt://127.0.0.1:${port}`, DRAGSILK_NEO4J_AUTH_FILE: join(home, '.secrets', 'dragsilk-neo4j-auth') });
    expect(r.code).toBe(1);
    expect(r.err.trim().split('\n')).toEqual([`sample: ${DB_DOWN_LINE}`]);
    expect(r.err).not.toMatch(/Neo4j 4\.0|Failed to connect|ServiceUnavailable/);
  }, 60_000);
});
