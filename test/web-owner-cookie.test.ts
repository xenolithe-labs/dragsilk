// V2 (security review 2): after a server restart the browser still holds the old owner cookie, so the first change is refused ("only for the
// owner's page") until the event stream reconnects and is given the new one. The page asks for a new cookie (a GET of the event stream, read
// only as far as its headers) and sends the change once more, once. Measured in real Chromium: refused straight after a restart, accepted
// about 2 s later when the stream had reconnected.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gql } from '../web/src/graph.ts';

const REFUSED = { errors: [{ message: 'the name "owner" is only for the owner\'s page. Use your own agent name.', extensions: { code: 'REFUSED', status: 403 } }] };
const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200 });

afterEach(() => vi.unstubAllGlobals());

describe('the page renews the owner cookie once when a change is refused as not from the owner\'s page', () => {
  it('asks /api/events for a new cookie, then sends the change again', async () => {
    const seen: string[] = [];
    let posts = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/events') return new Response('', { status: 200 });
      return ++posts === 1 ? json(REFUSED) : json({ data: { ok: true } });
    });
    await expect(gql('mutation { x }')).resolves.toEqual({ ok: true });
    expect(seen).toEqual(['POST /graphql', 'GET /api/events', 'POST /graphql']);
  });

  it('retries once only: a second refusal is the answer', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? 'GET'} ${url}`);
      return url === '/api/events' ? new Response('', { status: 200 }) : json(REFUSED);
    });
    await expect(gql('mutation { x }')).rejects.toThrow(/owner's page/);
    expect(seen).toEqual(['POST /graphql', 'GET /api/events', 'POST /graphql']);
  });

  it('another error is not retried', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? 'GET'} ${url}`);
      return json({ errors: [{ message: 'unknown release', extensions: { code: 'REFUSED', status: 400 } }] });
    });
    await expect(gql('mutation { x }')).rejects.toThrow(/unknown release/);
    expect(seen).toEqual(['POST /graphql']);
  });
});
