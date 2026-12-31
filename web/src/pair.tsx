// Open on your phone (#/phone), two faces of one route. On the computer (loopback) it is the pairing panel: the network switch, a pairing
// code with its QR, the self-check, the paired devices and the known limits. On a paired phone it is "This phone".
// The code and the link are secrets: they live in this component's state only, are never written to the console, storage or the URL.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError } from './graph.ts';
import { hashOf } from './hash.ts';
import {
  cancelOffer,
  checkNetwork,
  forgetDevice,
  forgetThisPhone,
  getDevices,
  getNetwork,
  getOffer,
  getThisPhone,
  homeNetwork,
  makeOffer,
  renameDevice,
  renameThisPhone,
  setNetwork,
  type Device,
  type MadeOffer,
  type NetworkStatus,
  type OfferStatus,
  type ThisPhone,
} from './net.ts';

/** What the phone layout's top bar calls the page: "This phone" on a paired phone, "Open on your phone" on the computer. */
let title = 'This phone';
const subs = new Set<() => void>();
export const usePhoneTitle = (): string =>
  useSyncExternalStore(
    (cb) => (subs.add(cb), () => void subs.delete(cb)),
    () => title,
  );
const setTitle = (t: string): void => {
  if (t !== title) {
    title = t;
    subs.forEach((f) => f());
  }
};

const words = (e: unknown): string => (e instanceof ApiError ? e.message : 'Something went wrong. Nothing was changed.');

/** A date and time in plain words: "25 Dec, 14:12". */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const when = (iso: string | null | undefined): string => {
  if (!iso) return 'never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const ago = (iso: string | null | undefined, now: number): string => {
  if (!iso) return 'never';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return when(iso);
};

/** Runs `fn` now and every `ms` while the page is visible (it stops when hidden and runs again when shown). */
function useVisiblePoll(fn: () => void | Promise<void>, ms: number): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let t: number | undefined;
    const tick = () => {
      if (document.visibilityState === 'visible') void ref.current();
    };
    const start = () => {
      window.clearInterval(t);
      t = window.setInterval(tick, ms);
      tick();
    };
    const vis = () => (document.visibilityState === 'visible' ? start() : window.clearInterval(t));
    vis();
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [ms]);
}

function useNow(ms = 1000): number {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => {
    const i = window.setInterval(() => setN(Date.now()), ms);
    return () => window.clearInterval(i);
  }, [ms]);
  return n;
}

/* ───────────────────────── the route ───────────────────────── */

export function PhoneRoute() {
  const [me, setMe] = useState<ThisPhone | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    getThisPhone().then(
      (r) => {
        setMe(r);
        setErr(null);
      },
      (e: unknown) => setErr(words(e)),
    );
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    if (me) setTitle(me.paired ? 'This phone' : 'Open on your phone');
  }, [me]);
  if (err && !me)
    return (
      <div className="pairp pad">
        <h1 className="sr">Open on your phone</h1>
        <p role="alert">{err}</p>
        <button className="btn" type="button" data-keep onClick={load}>
          Try again
        </button>
      </div>
    );
  if (!me)
    return (
      <div className="pairp pad">
        <h1 className="sr">Open on your phone</h1>
        <p className="muted" role="status">
          Reading...
        </p>
      </div>
    );
  return me.paired ? <ThisPhonePage me={me} onChange={load} /> : <MacPanel />;
}

/* ───────────────────────── This phone (a paired phone) ───────────────────────── */

function ThisPhonePage({ me, onChange }: { me: Extract<ThisPhone, { paired: true }>; onChange: () => void }) {
  const [name, setName] = useState(me.device.name);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const dirty = name.trim() !== me.device.name;
  const save = async () => {
    setBusy(true);
    try {
      await renameThisPhone(name.trim());
      setMsg({ bad: false, text: 'Name saved.' });
      onChange();
    } catch (e) {
      setMsg({ bad: true, text: words(e) });
    } finally {
      setBusy(false);
    }
  };
  const forget = async () => {
    setBusy(true);
    try {
      await forgetThisPhone();
      location.replace('/pair'); // the server's own page takes over
    } catch (e) {
      setMsg({ bad: true, text: words(e) });
      setBusy(false);
    }
  };
  return (
    <div className="ppage pairp thisphone" data-keep>
      <h1 className="sr">This phone</h1>
      <form
        className="tp-name"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && !busy) void save();
        }}
      >
        <label htmlFor="tp-name" className="tp-l">
          Name of this phone
        </label>
        <div className="tp-row">
          <input id="tp-name" className="field" value={name} maxLength={40} autoComplete="off" autoCapitalize="words" spellCheck={false} onChange={(e) => setName(e.target.value)} />
          <button className="btn" type="submit" disabled={!dirty || busy || name.trim() === ''}>
            Save name
          </button>
        </div>
        {msg && (
          <p className={msg.bad ? 'tp-msg bad-t' : 'tp-msg'} role={msg.bad ? 'alert' : 'status'}>
            {msg.text}
          </p>
        )}
      </form>
      <dl className="tp-kv">
        <div>
          <dt>Paired</dt>
          <dd>{when(me.device.pairedAt)}</dd>
        </div>
        <div>
          <dt>Address</dt>
          <dd className="mono">{me.host ?? location.host}</dd>
        </div>
      </dl>
      <p className="tp-note">Pairing another phone, forgetting other phones and the network switch are on this computer, under Open on your phone. They do not work from a phone.</p>
      <div className="tp-forget">
        {ask ? (
          <>
            <p className="dq">
              <b>Forget this phone?</b> It goes back to the pairing page at once. What it already changed stays in the history. To use it again, pair it again with a new code from this computer.
            </p>
            <div className="tp-btns">
              <button className="btn danger" type="button" disabled={busy} onClick={() => void forget()}>
                Forget this phone
              </button>
              <button className="btn primary" type="button" disabled={busy} onClick={() => setAsk(false)}>
                Keep it
              </button>
            </div>
          </>
        ) : (
          <>
            <button className="btn danger wide" type="button" onClick={() => setAsk(true)}>
              Forget this phone
            </button>
            <p className="why">This phone goes back to the pairing page at once.</p>
          </>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── the computer panel ───────────────────────── */

const LIMITS: [string, string][] = [
  ['Home network only.', 'The tracker is not on the internet. It answers on this Wi-Fi, and only while this computer is awake and the tracker is running. Do not forward a port from your router to it.'],
  ['Pair only on a Wi-Fi where every device is yours.', 'Any device on the same Wi-Fi can answer for this computer\'s name or address, and so receive the pairing link, the typed code or the phone\'s sign-in. After pairing, look at the list of paired phones here: one you do not know is a reason to forget it.'],
  ['Nothing is encrypted.', 'Someone who can watch the Wi-Fi traffic could read what the phone loads and copy its sign-in.'],
  ['A paired phone can change everything you can,', 'and so can anyone holding it unlocked. If a phone is lost, forget it here.'],
  ['A device that is not paired sees only the pairing page', 'and can try codes. That is why a code works once, for five minutes, and five wrong tries cancel it. The QR link still works after that.'],
];

function MacPanel() {
  const [net, setNet] = useState<NetworkStatus | null>(null);
  const [offerSt, setOfferSt] = useState<OfferStatus | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [offer, setOffer] = useState<MadeOffer | null>(null); // the secrets: this state only
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const now = useNow();

  const read = useCallback(async () => {
    try {
      const [n, o, d] = await Promise.all([getNetwork(), getOffer(), getDevices()]);
      setNet(n);
      setOfferSt(o);
      setDevices(d);
      setErr((e) => (e && /cannot be reached/.test(e) ? null : e));
    } catch (e) {
      setErr(words(e));
    }
  }, []);
  useVisiblePoll(read, 2000);

  // the secrets go as soon as the offer is no longer waiting for a phone
  useEffect(() => {
    if (!offer || !offerSt || offerSt.id === null) return; // an answer read before this offer was made says nothing about it
    // gone when this offer is no longer waiting, or when another offer is now the open one; an older offer's answer
    // (read just before this one was made) says nothing about it
    if (offerSt.id === offer.id ? offerSt.state !== 'pending' : offerSt.state === 'pending') setOffer(null);
  }, [offer, offerSt]);

  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(words(e));
    } finally {
      setBusy(null);
    }
    await read();
  };

  if (!net || !offerSt || !devices)
    return (
      <div className="pairp pad">
        <Head />
        {err ? (
          <p role="alert" className="bad-t">
            {err}
          </p>
        ) : (
          <p className="muted" role="status">
            Reading...
          </p>
        )}
      </div>
    );

  const firstIp = net.addresses.find((a) => /^\d/.test(a)) ?? net.addresses[0];
  return (
    <div className="pairp">
      <Head />
      {err && (
        <p className="pair-err" role="alert">
          {err}
        </p>
      )}
      <section className="pcard pswitch" aria-label="Network access">
        <button
          className={`sw ${net.on ? 'on' : 'off'}`}
          type="button"
          role="switch"
          aria-checked={net.on}
          aria-label="Network access"
          data-keep
          disabled={net.locked || busy !== null}
          onClick={() => void act('switch', () => setNetwork(!net.on))}
        >
          <span className="knob" aria-hidden="true" />
        </button>
        <b className="sw-word">{net.on ? 'On' : 'Off'}</b>
        <div className="sw-text">
          <b>Network access</b>
          <span>
            {net.on
              ? 'Phones on this Wi-Fi can open the tracker. A device that is not paired sees only the pairing page.'
              : `Only this computer can open the tracker, at ${location.host}.`}
          </span>
          {net.locked && <span className="pair-lock">It was set where the tracker was started (DRAGSILK_NETWORK), so this switch cannot change it. Unset it and restart the tracker.</span>}
        </div>
        {firstIp && <div className="sw-addr">This computer: {firstIp}</div>}
      </section>

      {net.state === 'off' && (
        <section className="pcard">
          <h2>Phones cannot reach the tracker while network access is off.</h2>
          <p>Turn it on to pair a phone. The tracker will then answer on this computer's network address as well as on this computer. A device that is not paired sees only the pairing page and cannot read or change anything.</p>
          {!net.locked && (
            <button className="btn primary" type="button" disabled={busy !== null} onClick={() => void act('switch', () => setNetwork(true))}>
              Turn network access on
            </button>
          )}
          <p className="muted">The QR code and the code are not shown while access is off.</p>
        </section>
      )}

      {net.state === 'no_network' && (
        <section className="pcard">
          <h2>This computer has no address on a home network.</h2>
          <p>Connect it to your Wi-Fi, then check again. Until then the tracker answers only on this computer.</p>
          <button className="btn primary" type="button" disabled={busy !== null} onClick={() => void act('check', checkNetwork)}>
            Check again
          </button>
        </section>
      )}

      {net.state === 'other_network' && (
        <section className="pcard pother">
          <h2>This computer is on a different network. The tracker is not open to it.</h2>
          <p>
            The tracker opens only to the networks you have named as home networks. This computer is on <span className="mono">{net.subnets.join(', ')}</span>. If this is your home network, add it. A phone must be on the same network.
          </p>
          <div className="pbtns">
            {net.subnets.map((sn) => (
              <button key={sn} className="btn primary" type="button" disabled={busy !== null || net.homeNetworks.includes(sn)} onClick={() => void act('add', () => homeNetwork({ add: sn }))}>
                Add {sn} as a home network
              </button>
            ))}
          </div>
        </section>
      )}

      {net.state === 'home' && <Pairing net={net} offerSt={offerSt} offer={offer} now={now} busy={busy} act={act} setOffer={setOffer} />}

      {net.on && net.state === 'home' && <Help net={net} busy={busy} act={act} now={now} />}

      <HomeNetworks net={net} busy={busy} act={act} />

      <DeviceList devices={devices} now={now} act={act} busy={busy} onPair={() => void act('offer', async () => setOffer(await makeOffer()))} canPair={net.state === 'home'} />

      <p className="muted pair-macnote">Making codes, forgetting phones and the network switch work only on this computer. The tracker refuses them from the network.</p>
      <section className="pcard plimits" aria-label="Known limits">
        <h2>Known limits, in plain words</h2>
        <ul>
          {LIMITS.map(([b, t]) => (
            <li key={b}>
              <b>{b}</b> {t}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Head() {
  return (
    <>
      <a className="pair-back" href={hashOf('roadmap')}>
        &larr; Back to the Roadmap
      </a>
      <h1>Open on your phone</h1>
      <p className="muted">Pair a phone once; after that it opens the tracker on its own.</p>
    </>
  );
}

type Act = (what: string, fn: () => Promise<unknown>) => Promise<void>;

function Pairing({ net, offerSt, offer, now, busy, act, setOffer }: { net: NetworkStatus; offerSt: OfferStatus; offer: MadeOffer | null; now: number; busy: string | null; act: Act; setOffer: (o: MadeOffer | null) => void }) {
  const make = () => act('offer', async () => setOffer(await makeOffer()));
  const left = offerSt.expiresAt ? Math.max(0, Math.round((new Date(offerSt.expiresAt).getTime() - now) / 1000)) : 0;
  const mmss = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const live = offerSt.state === 'pending' && left > 0;
  const qr = offer && /^<svg[\s>]/.test(offer.qrSvg) ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(offer.qrSvg)}` : null;
  const addrs = offer?.addresses ?? net.addresses;
  const code = offer?.code ?? '';

  if (offerSt.state === 'paired' && offerSt.device)
    return (
      <section className="pcard psuccess" role="status">
        <h2>Paired: {offerSt.device.name}, {ago(offerSt.device.at, now)}</h2>
        <p>The phone is in the tracker now. Its name and its last visit are in the list below.</p>
        <button className="btn primary" type="button" disabled={busy !== null} onClick={() => void make()}>
          Pair another phone
        </button>
      </section>
    );

  if (!live || !offer) {
    return (
      <section className="pcard pstart">
        {offerSt.state === 'expired' || (offerSt.state === 'pending' && left === 0) ? (
          <p role="status">
            <b>The code expired.</b> A code works for five minutes, once.
          </p>
        ) : offerSt.state === 'cancelled' ? (
          <p role="status">
            <b>That code was cancelled.</b> A new code cancels the old one.
          </p>
        ) : offerSt.state === 'pending' ? (
          <p role="status">
            <b>A code is open, but this page was reloaded and no longer has it.</b> Make a new code; it cancels the old one.
          </p>
        ) : (
          <p>
            Pair a phone with a QR code and a six-character code. Both work once and for five minutes. The phone must be on the same Wi-Fi.
          </p>
        )}
        <div className="pbtns">
          <button className="btn primary" type="button" disabled={busy !== null} onClick={() => void make()}>
            Make a pairing code
          </button>
        </div>
        <AddressRows addrs={net.addresses} />
      </section>
    );
  }

  return (
    <section className="pcard poffer" aria-label="Pairing code">
      <div className="pq">
        <div className="pair-qr">{qr ? <img src={qr} width={216} height={216} alt="QR code for the pairing link. Point the phone's camera at it." /> : <p className="muted">The QR code could not be drawn. Use the address and the code.</p>}</div>
        <p className="pcount" role="timer">
          Valid {mmss} more
        </p>
        <button className="btn wide" type="button" disabled={busy !== null} onClick={() => void make()}>
          Make a new code
        </button>
        <button className="btn quiet wide" type="button" disabled={busy !== null} onClick={() => void act('cancel', cancelOffer)}>
          Cancel this code
        </button>
        <p className="muted pcap">One use. Valid 5 minutes. A new code cancels the old one.</p>
      </div>
      <div className="pright">
        <ol className="psteps">
          <li>
            <b>Join the same Wi-Fi</b> on the phone.
          </li>
          <li>
            <b>Point the phone's camera at the code</b> and open the link. The phone is paired at once, no password.
          </li>
          <li>
            <b>No camera, or the link does not open?</b> On the phone open this address, then type the six letters and numbers on the page that comes up:
          </li>
        </ol>
        <AddressRows addrs={addrs} />
        <p className="pcl">Short code (six letters and numbers)</p>
        <p className="pair-code" aria-label="Pairing code">
          {code}
        </p>
        {offerSt.codeDead ? (
          <p className="pair-dead" role="status">
            <b>The typed code stopped working after five wrong tries.</b> The QR link still works.
          </p>
        ) : (
          <p className="pair-wait" role="status">
            <b>Waiting for a phone.</b> When a phone pairs, this page says so, with its name.
          </p>
        )}
      </div>
    </section>
  );
}

function AddressRows({ addrs }: { addrs: string[] }) {
  if (addrs.length === 0) return null;
  const local = addrs.filter((a) => /\.local:/i.test(a));
  const ips = addrs.filter((a) => !/\.local:/i.test(a));
  const first = local[0] ?? ips[0]!;
  const rest = addrs.filter((a) => a !== first);
  return (
    <div className="paddr">
      <p className="pcl">Open this address on the phone</p>
      <Addr a={first} />
      {rest.length > 0 && <p className="pcl">If that one does not open, try:</p>}
      {rest.map((a) => (
        <Addr key={a} a={a} />
      ))}
    </div>
  );
}
function Addr({ a }: { a: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="pair-addr">
      <code className="mono">{a}</code>
      <button
        className="btn"
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(a).then(() => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1500);
          }, () => undefined);
        }}
      >
        {done ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function Help({ net, busy, act, now }: { net: NetworkStatus; busy: string | null; act: Act; now: number }) {
  const sc = net.selfCheck;
  const reached = net.lastNetworkRequestAt;
  return (
    <section className="pcard phelp" aria-label="If a phone cannot open the tracker">
      {reached ? (
        <p className="phelp-l">
          <b>A phone reached the tracker {ago(reached, now)}.</b>
        </p>
      ) : (
        <p className="phelp-l pwarn">
          <b>No phone has reached the tracker yet.</b> If you have tried, this computer's firewall may be blocking it.
        </p>
      )}
      <p>
        The tracker cannot see the firewall and cannot change it. Other common causes, to check first: a guest Wi-Fi or a router that keeps devices apart, a VPN on the phone, the phone on mobile data instead of Wi-Fi.
      </p>
      <p>
        <b>macOS.</b> The first time, macOS may ask whether the application "node" may accept incoming network connections. Click <b>Allow</b>. If it went away or you clicked Deny: open System Settings, Network, Firewall, Options, find <b>node</b> (the tracker runs inside it) and set it to allow incoming connections.
      </p>
      <div className="pbtns">
        <button className="btn" type="button" disabled={busy !== null} onClick={() => void act('check', checkNetwork)}>
          Check again
        </button>
      </div>
      {sc && (
        <p className="pcheck" role="status">
          {sc.result === 'reachable' && (
            <>
              The tracker answers on this computer's own address ({sc.address}), checked at {when(sc.checkedAt)}. That shows only that it is listening there; it does not show that your router or this computer's firewall lets a phone through.
            </>
          )}
          {sc.result === 'not_reachable' && <>The tracker did not answer on this computer's own address ({sc.address}), checked at {when(sc.checkedAt)}. Check again in a moment. If it keeps failing, turn network access off and on.</>}
          {sc.result === 'no_network' && <>This computer has no address on a home network.</>}
          {sc.result === 'other_network' && <>This computer is on a different network than the home networks.</>}
          {sc.result === 'off' && <>Network access is off.</>}
        </p>
      )}
    </section>
  );
}

function HomeNetworks({ net, busy, act }: { net: NetworkStatus; busy: string | null; act: Act }) {
  if (net.homeNetworks.length === 0 && net.state !== 'other_network') return null;
  return (
    <section className="pcard phome" aria-label="Home networks">
      <h2>Home networks</h2>
      <p className="muted">The tracker opens only to phones on these networks.</p>
      {net.homeNetworks.length === 0 ? (
        <p>None yet.</p>
      ) : (
        <ul>
          {net.homeNetworks.map((h) => (
            <li key={h}>
              <span className="mono">{h}</span>
              {net.subnets.includes(h) && <span className="muted"> (this computer is on it now)</span>}
              <button className="btn" type="button" disabled={busy !== null} aria-label={`Remove ${h}`} onClick={() => void act('remove', () => homeNetwork({ remove: h }))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DeviceList({ devices, now, act, busy, onPair, canPair }: { devices: Device[]; now: number; act: Act; busy: string | null; onPair: () => void; canPair: boolean }) {
  const [ask, setAsk] = useState<string | null>(null);
  return (
    <section className="pdevices" aria-label="Paired phones">
      <h2>Paired phones</h2>
      {devices.length === 0 ? (
        <p className="muted">No phone is paired yet.</p>
      ) : (
        <ul className="pdev">
          {devices.map((d) => (
            <li key={d.id} className={ask === d.id ? 'asking' : ''}>
              <DeviceRow d={d} now={now} act={act} busy={busy} onForget={() => setAsk(d.id)} />
              {ask === d.id && (
                <div className="pdev-ask" role="group" aria-label={`Forget ${d.name}`}>
                  <p>
                    <b>Forget "{d.name}"?</b> That phone goes back to the pairing page at once. What it already changed stays (in the history it shows as made on "{d.name}"). To use it again, pair it again with a new code.
                  </p>
                  <div className="pbtns">
                    <button className="btn danger" type="button" disabled={busy !== null} onClick={() => void act('forget', () => forgetDevice(d.id)).then(() => setAsk(null))}>
                      Forget {d.name}
                    </button>
                    <button className="btn primary" type="button" onClick={() => setAsk(null)}>
                      Keep it
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canPair && (
        <button className="btn primary" type="button" disabled={busy !== null} onClick={onPair}>
          Pair another phone
        </button>
      )}
    </section>
  );
}

function DeviceRow({ d, now, act, busy, onForget }: { d: Device; now: number; act: Act; busy: string | null; onForget: () => void }) {
  const [name, setName] = useState(d.name);
  const [bad, setBad] = useState<string | null>(null);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setName(d.name);
  }, [d.name]);
  const commit = async () => {
    editing.current = false;
    const n = name.trim();
    if (n === d.name) return;
    setBad(null);
    try {
      await renameDevice(d.id, n);
      await act('rename', async () => undefined);
    } catch (e) {
      setBad(words(e));
      setName(d.name);
    }
  };
  return (
    <div className="pdev-row">
      <div className="pd-name">
        <input
          className="field"
          aria-label={`Name of ${d.name}`}
          value={name}
          maxLength={40}
          autoComplete="off"
          spellCheck={false}
          onFocus={() => (editing.current = true)}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        {bad && (
          <span className="bad-t" role="alert">
            {bad}
          </span>
        )}
      </div>
      <span className="pd-k">
        <span className="pd-kl">Paired</span> {when(d.pairedAt)}
      </span>
      <span className="pd-k">
        <span className="pd-kl">Last seen</span> {ago(d.lastSeen, now)}
      </span>
      <button className="btn" type="button" disabled={busy !== null} aria-label={`Forget ${d.name}`} onClick={onForget}>
        Forget
      </button>
    </div>
  );
}
