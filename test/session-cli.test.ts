// I-120 on the command side: DRAGSILK_SESSION is parsed once with the environment, and a call that waited in the outbox
// is sent with the session it was made in. No database, no server.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Outbox, replay, type Sender } from '../src/cli/outbox.ts';
import { parseEnv } from '../src/env.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('DRAGSILK_SESSION', () => {
  it('is read once into the environment; a path is refused', () => {
    expect(parseEnv({ DRAGSILK_SESSION: 'a1b2-c3.d4:e5' }).session).toBe('a1b2-c3.d4:e5');
    expect(parseEnv({}).session).toBeNull();
    expect(() => parseEnv({ DRAGSILK_SESSION: '/Users/someone/work' })).toThrow(/a session id, never a path/);
  });

  it('a queued call keeps its session and is sent with it on replay; a call without one is sent without', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dragsilk-session-outbox-'));
    dirs.push(dir);
    const box = new Outbox(dir);
    const base = { v: 1 as const, at: '2026-12-30T12:00:00.000Z', command: 'note slice-a log', mutation: 'addNote', variables: { id: 'slice-a', section: 'log', text: 'x' }, by: 'builder-1' };
    await box.append([{ ...base, clientKey: 'k1', session: 'S1' }, { ...base, clientKey: 'k2' }]);
    const sent: { by: string; clientKey: string; session?: string }[] = [];
    const sender: Sender = {
      send: async (_m, _v, caller) => {
        sent.push(caller);
        return { kind: 'ok', done: { ok: true, id: null, message: null, change: null } };
      },
      agentOf: async () => null,
    };
    const r = await replay(box, sender);
    expect(r.sent).toBe(2);
    expect(sent).toEqual([{ by: 'builder-1', clientKey: 'k1', session: 'S1' }, { by: 'builder-1', clientKey: 'k2' }]);
  });
});
