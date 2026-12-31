// Pairing: how a phone on the home network becomes a device the tracker answers.
//
//   offer    made on the computer: a long one-time link token and a six-character code, valid 5 minutes, single use.
//            A new offer cancels the old one; five wrong codes cancel the offer.
//   device   what the phone gets when it redeems an offer: a cookie holding 32 random bytes. The server keeps only the
//            SHA-256 of it (a fast hash is enough: the value is 256 random bits, nothing to guess or to stretch, unlike a
//            password) with the device's name and times, in a file of mode 600. Never in the graph, the export, a log.
//
// Time and randomness are injected so the tests can use fixed values and a clock they move.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const COOKIE_NAME = 'dragsilk_device';
export const COOKIE_MAX_AGE_S = 400 * 24 * 3600;
export const OFFER_MS = 5 * 60_000;
export const MAX_WRONG = 5;
/** No 0 O Q 1 I L 5 S 2 Z 8 B: nothing that looks like something else. 24 characters. */
export const CODE_ALPHABET = 'ACDEFGHJKMNPRTUVWXY34679';

export interface Device {
  id: string;
  name: string;
  pairedAt: string;
  lastSeen: string;
  lastAddress: string;
}
interface Stored extends Device {
  hash: string;
}

export type OfferState = 'pending' | 'paired' | 'expired' | 'cancelled';
export interface Offer {
  id: string;
  /** The link token (43 characters). Shown once, to the computer that asked. */
  token: string;
  /** XXX-XXX */
  code: string;
  expiresAt: string;
}
export interface OfferStatus {
  state: OfferState | 'none';
  id: string | null;
  expiresAt: string | null;
  triesLeft: number | null;
  /** When paired: who and when. */
  device: { name: string; at: string } | null;
  /** Five wrong codes stopped the typed code. The link of the same offer still works until it expires or is used. */
  codeDead: boolean;
}

export type Fail = 'wrong' | 'expired' | 'used' | 'cancelled' | 'unknown' | 'slow';
export type Redeemed = { ok: true; cookie: string; device: Device } | { ok: false; reason: Fail; triesLeft?: number; retryAfterSeconds?: number };

interface OfferRec {
  id: string;
  tokenHash: string;
  code: string;
  expiresAtMs: number;
  tries: number;
  /** Five wrong codes: the typed code is dead, the link is not. */
  codeDead: boolean;
  state: OfferState;
  device: { name: string; at: string } | null;
}

export interface PairingOptions {
  /** The devices file (mode 600), or null to keep them in memory only. */
  file: string | null;
  now?: () => number;
  random?: (n: number) => Buffer;
  /** Attempts per peer address in `windowMs` (default 10 in 60 s). */
  maxAttempts?: number;
  windowMs?: number;
  /** Called with the id of a device that was forgotten, so its open streams can be closed. */
  onForget?: (id: string) => void;
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const iso = (ms: number): string => new Date(ms).toISOString();
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** "iPhone", "Android phone", "Mac", else "Device". */
export function deviceKind(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  if (/iPhone|iPod/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android phone';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  return 'Device';
}

/** The text the owner types or reads: upper case, no spaces or hyphens. */
export const cleanCode = (raw: string): string => raw.toUpperCase().replace(/[\s-]+/g, '');
export const showCode = (c: string): string => `${c.slice(0, 3)}-${c.slice(3)}`;

export class Pairing {
  private readonly now: () => number;
  private readonly random: (n: number) => Buffer;
  private readonly file: string | null;
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly onForget: (id: string) => void;
  private devices = new Map<string, Stored>(); // by hash
  private forgotten: { hash: string; name: string; at: string }[] = [];
  private offers: OfferRec[] = []; // newest last; the last is the current one
  private attempts = new Map<string, number[]>();
  private lastWrite = 0;

  constructor(o: PairingOptions) {
    this.now = o.now ?? Date.now;
    this.random = o.random ?? randomBytes;
    this.file = o.file;
    this.maxAttempts = o.maxAttempts ?? 10;
    this.windowMs = o.windowMs ?? 60_000;
    this.onForget = o.onForget ?? (() => undefined);
    this.load();
  }

  // ---- the file ----
  private load(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as { devices?: Stored[]; forgotten?: { hash: string; name: string; at: string }[] };
      for (const d of j.devices ?? []) this.devices.set(d.hash, d);
      this.forgotten = j.forgotten ?? [];
    } catch {
      // fail closed: nobody is paired. The unreadable file is kept next to it.
      try {
        renameSync(this.file, `${this.file}.unreadable`);
      } catch {
        /* nothing more to do */
      }
      process.stderr.write(`tracker: the paired-devices file ${this.file} could not be read; no device is paired now (the old file is kept as .unreadable)\n`);
    }
  }

  private save(): void {
    this.lastWrite = this.now();
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, devices: [...this.devices.values()], forgotten: this.forgotten }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  // ---- offers ----
  private current(): OfferRec | null {
    const o = this.offers[this.offers.length - 1] ?? null;
    if (o && o.state === 'pending' && this.now() >= o.expiresAtMs) o.state = 'expired';
    return o;
  }

  makeOffer(): Offer {
    const old = this.current();
    if (old && old.state === 'pending') old.state = 'cancelled';
    const token = this.random(32).toString('base64url');
    const code = this.newCode();
    const rec: OfferRec = { id: this.random(6).toString('hex'), tokenHash: sha(token), code, expiresAtMs: this.now() + OFFER_MS, tries: 0, codeDead: false, state: 'pending', device: null };
    this.offers.push(rec);
    if (this.offers.length > 20) this.offers.shift();
    return { id: rec.id, token, code: showCode(code), expiresAt: iso(rec.expiresAtMs) };
  }

  private newCode(): string {
    let out = '';
    const limit = 256 - (256 % CODE_ALPHABET.length); // bytes at or above this would favour the first characters
    while (out.length < 6) for (const b of this.random(12)) if (b < limit && out.length < 6) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
    return out;
  }

  cancelOffer(): boolean {
    const o = this.current();
    if (!o || o.state !== 'pending') return false;
    o.state = 'cancelled';
    return true;
  }

  offerStatus(): OfferStatus {
    const o = this.current();
    if (!o) return { state: 'none', id: null, expiresAt: null, triesLeft: null, device: null, codeDead: false };
    return { state: o.state, id: o.id, expiresAt: iso(o.expiresAtMs), triesLeft: o.state === 'pending' && !o.codeDead ? MAX_WRONG - o.tries : null, device: o.device, codeDead: o.codeDead };
  }

  // ---- redeeming ----
  /** Counts the attempt; false when this peer has made too many. */
  private allowed(peer: string): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const now = this.now();
    const recent = (this.attempts.get(peer) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.maxAttempts) {
      this.attempts.set(peer, recent);
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.attempts.set(peer, recent);
    if (this.attempts.size > 500) for (const [k, v] of this.attempts) if (v.every((t) => now - t >= this.windowMs)) this.attempts.delete(k);
    return { ok: true };
  }

  private finish(o: OfferRec, peer: string, userAgent: string | undefined): Redeemed {
    const cookie = this.random(32).toString('base64url');
    const at = iso(this.now());
    const names = new Set([...this.devices.values()].map((d) => d.name.toLowerCase()));
    const base = deviceKind(userAgent);
    let name = base;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    const device: Stored = { id: this.random(6).toString('hex'), name, pairedAt: at, lastSeen: at, lastAddress: peer, hash: sha(cookie) };
    this.devices.set(device.hash, device);
    o.state = 'paired';
    o.device = { name, at };
    this.save();
    const { hash: _hash, ...plain } = device;
    return { ok: true, cookie, device: plain };
  }

  /** The QR link: `/pair?t=<token>`. */
  redeemToken(token: string, peer: string, userAgent?: string): Redeemed {
    const gate = this.allowed(peer);
    if (!gate.ok) return { ok: false, reason: 'slow', retryAfterSeconds: gate.retryAfterSeconds };
    const h = sha(token);
    this.current(); // moves an overdue offer to expired
    const o = this.offers.find((x) => same(x.tokenHash, h));
    if (!o) return { ok: false, reason: 'unknown' };
    if (o.state === 'pending' && this.now() >= o.expiresAtMs) o.state = 'expired';
    if (o.state === 'paired') return { ok: false, reason: 'used' };
    if (o.state !== 'pending') return { ok: false, reason: o.state };
    return this.finish(o, peer, userAgent);
  }

  /**
   * The six characters typed on the phone. Every failure is the same answer (`wrong`, no count, whether or not an offer is
   * open, used, expired or dead), so a device on the network cannot tell whether the owner is pairing right now. Five wrong
   * codes kill the typed code of the offer, not its link.
   */
  redeemCode(raw: string, peer: string, userAgent?: string): Redeemed {
    const gate = this.allowed(peer);
    if (!gate.ok) return { ok: false, reason: 'slow', retryAfterSeconds: gate.retryAfterSeconds };
    const o = this.current();
    if (!o || o.state !== 'pending' || o.codeDead) return { ok: false, reason: 'wrong' };
    const typed = cleanCode(typeof raw === 'string' ? raw.slice(0, 40) : '');
    if (typed.length === 6 && same(typed, o.code)) return this.finish(o, peer, userAgent);
    o.tries++;
    if (o.tries >= MAX_WRONG) o.codeDead = true;
    return { ok: false, reason: 'wrong' };
  }

  // ---- devices ----
  /** The device that owns this cookie value, and note that it was seen (the file is written at most once a minute for that). */
  authenticate(cookies: string | readonly string[] | undefined, peer: string): Device | null {
    // several cookies of the same name can arrive (another program on another port of this host may set one): the first that is a device wins
    const d = [typeof cookies === 'string' ? cookies : (cookies ?? [])].flat().map((c) => this.devices.get(sha(c))).find((x) => x !== undefined);
    if (!d) return null;
    const now = this.now();
    const moved = d.lastAddress !== peer;
    d.lastSeen = iso(now);
    d.lastAddress = peer;
    if (moved || now - this.lastWrite > 60_000) this.save();
    const { hash: _hash, ...plain } = d;
    return plain;
  }

  /** "forgotten" when this cookie once belonged to a device that was forgotten, else "unknown". */
  forgottenInfo(cookies: readonly string[]): { name: string; at: string } | null {
    for (const c of cookies) {
      const h = sha(c);
      const f = this.forgotten.find((x) => x.hash === h);
      if (f) return { name: f.name, at: f.at };
    }
    return null;
  }

  list(): Device[] {
    return [...this.devices.values()].map(({ hash: _hash, ...d }) => d).sort((a, b) => (a.pairedAt < b.pairedAt ? -1 : 1));
  }

  private byId(id: string): Stored | null {
    for (const d of this.devices.values()) if (d.id === id) return d;
    return null;
  }

  rename(id: string, name: unknown): Device | { error: string } {
    const d = this.byId(id);
    if (!d) return { error: 'no such device' };
    if (typeof name !== 'string') return { error: 'the name must be text' };
    const n = name.trim();
    // eslint-disable-next-line no-control-regex -- refusing control characters is the point
    if (n.length < 1 || n.length > 40 || /[\u0000-\u001f\u007f]/.test(n)) return { error: 'the name must be 1 to 40 plain characters' };
    for (const o of this.devices.values()) if (o !== d && o.name.toLowerCase() === n.toLowerCase()) return { error: 'another device has that name' };
    d.name = n;
    this.save();
    const { hash: _hash, ...plain } = d;
    return plain;
  }

  forget(id: string): boolean {
    const d = this.byId(id);
    if (!d) return false;
    this.devices.delete(d.hash);
    this.forgotten.push({ hash: d.hash, name: d.name, at: iso(this.now()) });
    if (this.forgotten.length > 50) this.forgotten.shift();
    this.save();
    this.onForget(d.id);
    return true;
  }
}
