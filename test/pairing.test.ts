// Pairing (src/server/pairing.ts) with a clock the test moves and a fixed random source: no real secret is ever used here.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CODE_ALPHABET, Pairing, cleanCode, deviceKind, type PairingOptions } from '../src/server/pairing.ts';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmpDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'tracker-pairing-'));
  dirs.push(d);
  return d;
};

/** A "random" source that counts up, so every value differs and the test knows them. */
function fixedRandom(): (n: number) => Buffer {
  let k = 0;
  return (n) => {
    k++;
    return Buffer.from(Array.from({ length: n }, (_v, i) => (k * 37 + i * 11) % 256));
  };
}

function make(over: Partial<PairingOptions> = {}) {
  const clock = { t: 1_800_000_000_000 };
  const p = new Pairing({ file: null, now: () => clock.t, random: fixedRandom(), ...over });
  return { p, clock };
}
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';

describe('the offer', () => {
  it('a code is six characters from the alphabet without look-alikes, shown XXX-XXX', () => {
    expect(CODE_ALPHABET).toHaveLength(24);
    for (const bad of '0OQ1IL5S2Z8B') expect(CODE_ALPHABET).not.toContain(bad);
    const { p } = make();
    for (let i = 0; i < 30; i++) {
      const o = p.makeOffer();
      expect(o.code).toMatch(/^[ACDEFGHJKMNPRTUVWXY34679]{3}-[ACDEFGHJKMNPRTUVWXY34679]{3}$/);
      expect(o.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });

  it('the link works once; the second use is "used"', () => {
    const { p } = make();
    const o = p.makeOffer();
    const a = p.redeemToken(o.token, '192.168.1.20', IPHONE);
    expect(a.ok).toBe(true);
    expect(p.redeemToken(o.token, '192.168.1.20', IPHONE)).toMatchObject({ ok: false, reason: 'used' });
    expect(p.offerStatus()).toMatchObject({ state: 'paired', device: { name: 'iPhone' } });
  });

  it('the short code works once, with lower case, no hyphen and spaces; the link of the same offer is then used too', () => {
    const { p } = make();
    const o = p.makeOffer();
    const typed = ` ${o.code.toLowerCase().replace('-', ' ')} `;
    expect(cleanCode(typed)).toBe(o.code.replace('-', ''));
    expect(p.redeemCode(typed, '192.168.1.20', IPHONE).ok).toBe(true);
    expect(p.redeemCode(o.code, '192.168.1.21', IPHONE)).toEqual({ ok: false, reason: 'wrong' }); // a code that is used answers like any wrong code
    expect(p.redeemToken(o.token, '192.168.1.21', IPHONE)).toMatchObject({ ok: false, reason: 'used' });
  });

  it('expires after five minutes by the injected clock, for the link and the code', () => {
    const { p, clock } = make();
    const o = p.makeOffer();
    clock.t += 5 * 60_000 - 1;
    expect(p.offerStatus().state).toBe('pending');
    clock.t += 1;
    expect(p.offerStatus().state).toBe('expired');
    expect(p.redeemToken(o.token, '192.168.1.20')).toMatchObject({ ok: false, reason: 'expired' });
    expect(p.redeemCode(o.code, '192.168.1.20')).toEqual({ ok: false, reason: 'wrong' });
  });

  it('five wrong codes kill the typed code, not the link; the answer never counts tries', () => {
    const { p } = make();
    const o = p.makeOffer();
    for (let i = 1; i <= 4; i++) expect(p.redeemCode('AAAAAA', '192.168.1.20')).toEqual({ ok: false, reason: 'wrong' });
    expect(p.offerStatus()).toMatchObject({ state: 'pending', triesLeft: 1, codeDead: false });
    expect(p.redeemCode('AAAAAA', '192.168.1.20')).toEqual({ ok: false, reason: 'wrong' });
    expect(p.offerStatus()).toMatchObject({ state: 'pending', triesLeft: null, codeDead: true });
    expect(p.redeemCode(o.code, '192.168.1.20')).toEqual({ ok: false, reason: 'wrong' }); // even the right code
    expect(p.redeemToken(o.token, '192.168.1.20').ok).toBe(true); // the 256-bit link of the same offer still works
    expect(p.offerStatus().state).toBe('paired');
  });

  it('a wrong code looks the same with no offer, a used, an expired, a dead or an open offer', () => {
    const { p, clock } = make();
    const none = p.redeemCode('AAAAAA', '10.0.0.1');
    const o = p.makeOffer();
    const open = p.redeemCode('AAAAAA', '10.0.0.2');
    expect(open).toEqual(none);
    p.redeemToken(o.token, '10.0.0.3');
    expect(p.redeemCode('AAAAAA', '10.0.0.4')).toEqual(none);
    p.makeOffer();
    clock.t += 6 * 60_000;
    expect(p.redeemCode('AAAAAA', '10.0.0.5')).toEqual(none);
  });

  it('a new offer cancels the old one: its link and its code stop working', () => {
    const { p } = make();
    const old = p.makeOffer();
    const fresh = p.makeOffer();
    expect(p.redeemToken(old.token, '192.168.1.20')).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(p.redeemCode(old.code, '192.168.1.20')).toMatchObject({ ok: false, reason: 'wrong' }); // the old code is simply a wrong code now
    expect(p.redeemToken(fresh.token, '192.168.1.20').ok).toBe(true);
  });

  it('a link this server never made is "unknown"; with no offer at all a code is "none"', () => {
    const { p } = make();
    expect(p.redeemCode('ABCDEF', '192.168.1.20')).toEqual({ ok: false, reason: 'wrong' });
    p.makeOffer();
    expect(p.redeemToken('x'.repeat(43), '192.168.1.20')).toMatchObject({ ok: false, reason: 'unknown' });
  });

  it('cancel from the computer', () => {
    const { p } = make();
    const o = p.makeOffer();
    expect(p.cancelOffer()).toBe(true);
    expect(p.offerStatus().state).toBe('cancelled');
    expect(p.redeemToken(o.token, '192.168.1.20')).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(p.cancelOffer()).toBe(false);
  });
});

describe('the rate limit per peer', () => {
  it('ten tries a minute per address, then "slow" with a wait time, the other address unaffected, and it passes with time', () => {
    const { p, clock } = make({ maxAttempts: 10, windowMs: 60_000 });
    const o = p.makeOffer();
    // a different offer each time would reset the tries per offer: use the link token of an unknown kind, which only the rate limit sees
    for (let i = 0; i < 10; i++) expect(p.redeemToken('y'.repeat(43), '192.168.1.99')).toMatchObject({ reason: 'unknown' });
    const slow = p.redeemToken('y'.repeat(43), '192.168.1.99');
    expect(slow).toMatchObject({ ok: false, reason: 'slow' });
    expect((slow as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
    // even the right code from that address is refused while it is slowed down
    expect(p.redeemCode(o.code, '192.168.1.99')).toMatchObject({ ok: false, reason: 'slow' });
    expect(p.redeemCode(o.code, '192.168.1.100').ok).toBe(true);
    clock.t += 60_001;
    expect(p.redeemToken('y'.repeat(43), '192.168.1.99')).toMatchObject({ reason: 'unknown' });
  });
});

describe('devices', () => {
  it('named from the browser in plain words, with a number when the name is taken', () => {
    expect(deviceKind(IPHONE)).toBe('iPhone');
    expect(deviceKind('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile')).toBe('Android phone');
    expect(deviceKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('Mac');
    expect(deviceKind('curl/8')).toBe('Device');
    expect(deviceKind(undefined)).toBe('Device');
    const { p } = make();
    const names = [1, 2, 3].map(() => (p.redeemToken(p.makeOffer().token, '192.168.1.20', IPHONE) as { device: { name: string } }).device.name);
    expect(names).toEqual(['iPhone', 'iPhone 2', 'iPhone 3']);
  });

  it('the cookie finds its device and notes when and from where it was seen; a wrong value finds nothing', () => {
    const { p, clock } = make();
    const r = p.redeemToken(p.makeOffer().token, '192.168.1.20', IPHONE);
    if (!r.ok) throw new Error('should pair');
    clock.t += 5000;
    const d = p.authenticate(r.cookie, '192.168.1.31');
    expect(d).toMatchObject({ name: 'iPhone', lastAddress: '192.168.1.31' });
    expect(d?.lastSeen).toBe(new Date(clock.t).toISOString());
    expect(p.authenticate(`${r.cookie}x`, '192.168.1.31')).toBe(null);
    expect(p.authenticate(undefined, '192.168.1.31')).toBe(null);
    expect(p.list()[0]).not.toHaveProperty('hash');
  });

  it('several cookies of the same name: the first that is a device wins, a junk one does not lock the phone out', () => {
    const { p } = make();
    const r = p.redeemToken(p.makeOffer().token, '192.168.1.20', IPHONE);
    if (!r.ok) throw new Error('should pair');
    expect(p.authenticate(['junk-from-another-port', r.cookie], '192.168.1.20')).toMatchObject({ name: 'iPhone' });
    expect(p.authenticate([r.cookie, 'junk'], '192.168.1.20')).toMatchObject({ name: 'iPhone' });
    expect(p.authenticate(['junk', 'more junk'], '192.168.1.20')).toBe(null);
  });

  it('forget stops access at once, tells the server (for open streams) and is remembered as "forgotten"', () => {
    const forgotten: string[] = [];
    const { p } = make({ onForget: (id) => forgotten.push(id) });
    const r = p.redeemToken(p.makeOffer().token, '192.168.1.20', IPHONE);
    if (!r.ok) throw new Error('should pair');
    expect(p.authenticate(r.cookie, '192.168.1.20')).not.toBe(null);
    expect(p.forget(r.device.id)).toBe(true);
    expect(p.authenticate(r.cookie, '192.168.1.20')).toBe(null);
    expect(forgotten).toEqual([r.device.id]);
    expect(p.forgottenInfo([r.cookie])).toMatchObject({ name: 'iPhone' });
    expect(p.forget(r.device.id)).toBe(false);
  });

  it('rename: plain names only, and not a name another device has', () => {
    const { p } = make();
    const a = p.redeemToken(p.makeOffer().token, '192.168.1.20', IPHONE);
    const b = p.redeemToken(p.makeOffer().token, '192.168.1.21', IPHONE);
    if (!a.ok || !b.ok) throw new Error('should pair');
    expect(p.rename(a.device.id, ' My iPhone ')).toMatchObject({ name: 'My iPhone' });
    expect(p.rename(b.device.id, 'my iphone')).toEqual({ error: 'another device has that name' });
    expect(p.rename(b.device.id, '')).toHaveProperty('error');
    expect(p.rename(b.device.id, 'a\nb')).toHaveProperty('error');
    expect(p.rename(b.device.id, 'x'.repeat(41))).toHaveProperty('error');
    expect(p.rename(b.device.id, 7)).toHaveProperty('error');
    expect(p.rename('nope', 'x')).toEqual({ error: 'no such device' });
  });
});

describe('the devices file', () => {
  it('holds only a hash: never the cookie value, never the link token or the code; mode 600; survives a restart; forget removes it', () => {
    const dir = tmpDir();
    const file = join(dir, '.secrets', 'devices.json');
    const { p } = make({ file });
    const o = p.makeOffer();
    const r = p.redeemToken(o.token, '192.168.1.20', IPHONE);
    if (!r.ok) throw new Error('should pair');
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain(r.cookie);
    expect(text).not.toContain(o.token);
    expect(text).not.toContain(o.code);
    expect(text).toMatch(/"hash": "[0-9a-f]{64}"/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // another instance on the same file (a restart): the cookie still works
    const again = new Pairing({ file, now: () => 1_800_000_100_000, random: fixedRandom() });
    expect(again.authenticate(r.cookie, '192.168.1.20')).toMatchObject({ name: 'iPhone' });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(again.forget(r.device.id)).toBe(true);
    const third = new Pairing({ file, random: fixedRandom() });
    expect(third.authenticate(r.cookie, '192.168.1.20')).toBe(null);
    expect(third.list()).toEqual([]);
    expect(readFileSync(file, 'utf8')).not.toContain(r.cookie);
  });

  it('an unreadable file means nobody is paired (and the file is kept aside)', () => {
    const dir = tmpDir();
    const file = join(dir, 'devices.json');
    writeFileSync(file, '{ not json');
    const p = new Pairing({ file, random: fixedRandom() });
    expect(p.list()).toEqual([]);
    expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe('{ not json');
  });
});
