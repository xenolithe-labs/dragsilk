// I-145 number 5: a busy port says who holds it (a server of this tool, and whether it serves this data folder) and what to set.
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { portBusyMessage, portHolder } from '../src/server/port-busy.ts';
import { startTestServer } from './helpers.ts';
import { systemPort } from './ports.ts';

const open: Server[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => new Promise((ok) => s.close(ok))));
});
async function serve(handler: (url: string) => { status: number; body: string }): Promise<number> {
  const port = await systemPort();
  const s = createServer((req, res) => {
    const r = handler(req.url ?? '');
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(r.body);
  });
  open.push(s);
  await new Promise<void>((ok) => s.listen(port, '127.0.0.1', ok));
  return port;
}
const info = (id: string | null): { status: number; body: string } => ({ status: 200, body: JSON.stringify({ name: 'Dragsilk', ...(id ? { dataHome: { id } } : {}) }) });

describe('who holds a busy port', () => {
  it('a server of this tool for this data folder, for another one, one that does not say, a stranger, nothing', async () => {
    expect(await portHolder(await serve(() => info('aaaa')), 'aaaa')).toEqual({ kind: 'this-home' });
    expect(await portHolder(await serve(() => info('bbbb')), 'aaaa')).toEqual({ kind: 'other-home' });
    expect(await portHolder(await serve(() => info(null)), 'aaaa')).toEqual({ kind: 'dragsilk-unknown-home' });
    expect(await portHolder(await serve(() => ({ status: 404, body: '{}' })), 'aaaa')).toEqual({ kind: 'other' });
    expect(await portHolder(await serve(() => ({ status: 200, body: '{"name":"Other"}' })), 'aaaa')).toEqual({ kind: 'other' });
    expect(await portHolder(await systemPort(), 'aaaa')).toEqual({ kind: 'other' });
  });

  it('the message names the variable and the setting, and says whose server holds the port', async () => {
    const port = await serve(() => info('bbbb'));
    const m = await portBusyMessage(port, port, 'aaaa');
    expect(m).toMatch(new RegExp(`^port ${port} is not free\\. Port ${port} is held by another server of this tool that serves a DIFFERENT data folder\\. `));
    expect(m).toContain('DRAGSILK_PORT');
    expect(m).toContain('"port" in dragsilk.config.json');
    expect(await portBusyMessage(4600, 4610, 'aaaa')).toMatch(/^no free port from 4600 to 4610\. /);
  });

  it('startServer on a held port refuses with that message', async () => {
    const port = await serve(() => info('bbbb'));
    await expect(startTestServer({ port })).rejects.toThrow(/is not free\. Port \d+ is held by another server of this tool that serves a DIFFERENT data folder\. Choose another port: set DRAGSILK_PORT/);
  });
});
