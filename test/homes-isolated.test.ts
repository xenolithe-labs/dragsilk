// Two data homes on one machine never act on each other (review of data-home and install-path, F-1 to F-12): `dragsilk` finds only the server
// of its own data home, the database names and ports follow the data home (or its adoption record), the commit hook stays in the project's
// own repository, and the move's commit ignores the user's global git settings.
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findServer } from '../src/cli/client.ts';
import { homeIdOf } from '../src/env.ts';
import { cleanup, startTestServer, TEST_PORTS, trackEnv } from './helpers.ts';

const made: string[] = [];
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-homes-'));
  made.push(d);
  return d;
};
const servers: Server[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((done) => s.close(done))));
  made.forEach((d) => rmSync(d, { recursive: true, force: true }));
  cleanup();
});

/** A stand-in tracker on an ephemeral port (never 4600 to 4610: the live tracker and other test servers are there) that says which data home it serves. */
async function stub(home: string | null): Promise<number> {
  const s = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', ...(home ? { 'x-dragsilk-home': homeIdOf(home) } : {}) });
    res.end("The tracker's GraphQL API: POST /graphql");
  });
  servers.push(s);
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  return (s.address() as { port: number }).port;
}

describe('F-1: track talks only to the server of its own data home', () => {
  it('the home id is a stable hash of the real path: two spellings of one folder agree, two folders differ', () => {
    const a = scratch();
    const link = join(scratch(), 'link');
    symlinkSync(a, link);
    expect(homeIdOf(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(homeIdOf(link)).toBe(homeIdOf(a));
    expect(homeIdOf(scratch())).not.toBe(homeIdOf(a));
    expect(homeIdOf(a)).not.toContain(a); // the path itself is never sent
  });

  it('skips a server of another data home that answers first, and one that does not say whose it is', async () => {
    const mine = scratch();
    const other = await stub(scratch());
    const silent = await stub(null);
    const own = await stub(mine);
    // the scan order puts the foreign ones first, as 4600 (another checkout's server) comes before 4601
    const bases = [other, silent, own].map((p) => `http://127.0.0.1:${p}`);
    const r = await findServer(null, { homeId: homeIdOf(mine), bases });
    expect(r.base).toBe(`http://127.0.0.1:${own}`);
    expect(r.foreign).toEqual([other, silent]);
  });

  it('only another home answers: no server, and the reason names the port and says "another data folder"', async () => {
    const p = await stub(scratch());
    const r = await findServer(null, { homeId: homeIdOf(scratch()), bases: [`http://127.0.0.1:${p}`] });
    expect(r.base).toBeNull();
    expect(r.reason).toBe(`a tracker is running on port ${p}, but for another data folder, not this one; nothing was sent to it. Start this data folder's own server: pnpm start with the same DRAGSILK_HOME`);
  });

  it('DRAGSILK_URL still wins, with a one-line warning when that server serves another data home', async () => {
    const p = await stub(scratch());
    const r = await findServer(`http://127.0.0.1:${p}`, { homeId: homeIdOf(scratch()) });
    expect(r.base).toBe(`http://127.0.0.1:${p}`);
    expect(r.warning).toMatch(/^DRAGSILK_URL .* serves another data folder/);
    const same = scratch();
    const q = await stub(same);
    expect((await findServer(`http://127.0.0.1:${q}`, { homeId: homeIdOf(same) })).warning).toBeNull();
  });

  it('the server says its data home id on GET /graphql (header) and in /api/info', async () => {
    const home = scratch();
    const S = await startTestServer({ home });
    try {
      const g = await fetch(`${S.url}/graphql`);
      expect(g.headers.get('x-dragsilk-home')).toBe(homeIdOf(home));
      const info = (await (await fetch(`${S.url}/api/info`)).json()) as { dataHome?: { id: string } };
      expect(info.dataHome?.id).toBe(homeIdOf(home));
      // `dragsilk` of another data home with DRAGSILK_URL pointing at this server: used, with the one-line warning; its own home: no warning
      const other = await trackEnv(S, { DRAGSILK_HOME: scratch() }, 'list', 'work');
      expect(other.code).toBe(0);
      expect(other.err).toMatch(/DRAGSILK_URL http:\/\/127\.0\.0\.1:\d+ serves another data folder/);
      expect((await trackEnv(S, {}, 'list', 'work')).err).not.toContain('another data folder');
      // that other home's outbox is never replayed into this server: a call queued there stays there
      const otherHome = scratch();
      // (R3-6: queued because the dead address is that home's own server port, DRAGSILK_PORT)
      const q = await trackEnv(S, { DRAGSILK_HOME: otherHome, DRAGSILK_URL: `http://127.0.0.1:${TEST_PORTS.down}`, DRAGSILK_PORT: String(TEST_PORTS.down) }, 'new', 'item', '--title', 'queued in the other home', '--release', 'backlog');
      expect(q.out).toMatch(/^QUEUED/);
      const again = await trackEnv(S, { DRAGSILK_HOME: otherHome }, 'list', 'work');
      expect(again.err).toContain("are not sent to a server of another data folder");
      expect(readFileSync(join(otherHome, 'outbox', 'calls.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    } finally {
      await S.close();
    }
  });
});
