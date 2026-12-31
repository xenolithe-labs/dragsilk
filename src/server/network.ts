// Where requests may come from. Two rules, both about addresses, both IPv4 only. The network listener is IPv4 (0.0.0.0 on macOS,
// each private IPv4 address of this computer on every other platform, see `privateIpv4Addresses`) and never on ::, so an IPv6
// peer cannot connect at all:
//   * the PEER (who connects) is this computer (127.0.0.0/8) or a private address of the home network
//     (10/8, 172.16/12, 192.168/16, 169.254/16 link-local). Anyone else is dropped before a byte is read.
//   * the LOCAL address (which address of this computer was dialled) is loopback or a private one. A public address of this
//     computer (a modem in bridge mode) is refused too.
// And the HOST header must be one of the names this computer answers to (the allow-list, `Lan.hostAllowed`).
import { execFile } from 'node:child_process';
import { hostname } from 'node:os';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

/** `::ffff:192.168.1.5` is the IPv4 address 192.168.1.5. */
export const normalizeIp = (a: string | undefined): string => (a ?? '').replace(/^::ffff:/i, '');

const v4 = (a: string): number[] | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return null;
  const p = [m[1], m[2], m[3], m[4]].map(Number);
  return p.every((n) => n <= 255) ? p : null;
};

const toInt = (p: number[]): number => ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0;
const maskOf = (bits: number): number => (bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);

/** `192.168.68.0/24` from an address and a prefix length (the network address, not the host's). */
export function subnetOf(address: string, bits: number): string | null {
  const p = v4(address);
  if (!p || !Number.isInteger(bits) || bits < 0 || bits > 32) return null;
  const n = (toInt(p) & maskOf(bits)) >>> 0;
  return `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}/${bits}`;
}

/** A CIDR as the settings file and the computer panel write it (`192.168.68.0/24`): a private IPv4 network, /8 to /30, written as its network address. null when it is not one. */
export function parseCidr(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const bits = Number(m[2]);
  if (bits < 8 || bits > 30) return null;
  const sub = subnetOf(m[1]!, bits);
  if (!sub || sub !== `${m[1]}/${bits}`) return null;
  return isPrivateIp(m[1]!) ? sub : null;
}

export function inSubnet(address: string, cidr: string): boolean {
  const m = /^(.+)\/(\d+)$/.exec(cidr);
  const a = v4(normalizeIp(address));
  const n = m ? v4(m[1]!) : null;
  if (!a || !n || !m) return false;
  const mask = maskOf(Number(m[2]));
  return ((toInt(a) & mask) >>> 0) === ((toInt(n) & mask) >>> 0);
}

export const isLoopbackIp = (a: string): boolean => v4(a)?.[0] === 127;

export function isPrivateIp(a: string): boolean {
  const p = v4(a);
  if (!p) return false;
  const [x, y] = p as [number, number];
  return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
}

export type PeerKind = 'loopback' | 'lan' | 'refused';

/**
 * Who is this connection? `loopback` = a process on this computer that connected to 127.0.0.1. `lan` = a private address
 * (another device, or this computer itself dialling its own LAN address: that is treated like any device, on purpose).
 * `refused` = anything else.
 */
export function classifyPeer(remote: string | undefined, local: string | undefined): PeerKind {
  const r = normalizeIp(remote);
  const l = normalizeIp(local);
  const localOk = isLoopbackIp(l) || isPrivateIp(l);
  if (!localOk) return 'refused';
  if (isLoopbackIp(r)) return isLoopbackIp(l) ? 'loopback' : 'refused';
  if (isPrivateIp(r)) return 'lan';
  return 'refused';
}

/**
 * The interfaces that are virtual bridges, tunnels or VM networks of this computer, by name: the one list of them. Node reports no
 * property that tells a virtual interface from a real one (os.networkInterfaces() gives address, netmask, family, mac, internal,
 * cidr, scopeid), so the name decides. Their networks are never adopted as home networks, and in the per-address mode they are
 * not listened on unless the owner names their network in `home_networks` by hand.
 *   containers:  docker<n>, docker_gwbridge (Swarm), br-<id> (compose), veth*, podman*, nerdctl*, cni*, flannel*, cilium_*, weave,
 *                kube-bridge
 *   VMs:         virbr*, vnet<n> (libvirt), lxcbr*, lxdbr*, incusbr* (Incus), vmnet<n> (VMware), vboxnet<n> (VirtualBox),
 *                bridge<n> (macOS: Thunderbolt Bridge bridge0, Internet Sharing and VM shared networks bridge100)
 *   tunnels:     tun<n>, tap<n>, utun<n> (macOS), wg* (WireGuard; wg-quick names it after its file, wg-home), ppp<n>, ipsec<n>,
 *                cscotun* (Cisco AnyConnect), gpd<n> (GlobalProtect), nordlynx (NordVPN), proton<n> (Proton VPN), zt* (ZeroTier),
 *                tailscale* (Tailscale on Linux)
 * A bridge the owner made for the home LAN itself (`br0` on a server) is not on the list: `br-` needs the dash, as Docker names them.
 * A wg-quick interface named after a file that does not start with `wg` (`home`) cannot be told by name.
 */
const VIRTUAL_INTERFACE = /^(docker\d|docker_gwbridge|br-|veth|podman|nerdctl|cni|flannel|cilium_|weave|kube-bridge|virbr|vnet\d|lxcbr|lxdbr|incusbr|vmnet\d|vboxnet\d|bridge\d|tun\d|tap\d|utun\d|wg|ppp\d|ipsec\d|cscotun|gpd\d|nordlynx|proton\d|zt|tailscale)/;
export const isVirtualInterface = (name: string): boolean => VIRTUAL_INTERFACE.test(name);

const isV4 = (i: NetworkInterfaceInfo): boolean => i.family === 'IPv4' || (i.family as unknown) === 4;

/**
 * The private IPv4 addresses of this computer now (not loopback, not public, no IPv6) where the network listener listens when it
 * listens on each address (Linux refuses 0.0.0.0 beside 127.0.0.1 on one port): every one of a real interface, and one of a virtual
 * interface only when `isHome` says its network was named a home network. Another real network's address is listened on; the address
 * rules refuse its devices per connection.
 */
export function privateIpv4Addresses(interfaces: () => NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces, isHome: (address: string) => boolean = () => false): string[] {
  const out: string[] = [];
  for (const [name, infos] of Object.entries(interfaces())) {
    for (const i of infos ?? []) {
      if (!isV4(i) || i.internal || !isPrivateIp(i.address) || out.includes(i.address)) continue;
      if (isVirtualInterface(name) && !isHome(i.address)) continue;
      out.push(i.address);
    }
  }
  return out;
}

/** `Host.Local.:4600` becomes `<host>.local:4600`. null when there is no port or the text is not a host. */
export function normalizeHost(h: string | undefined): string | null {
  if (!h) return null;
  const m = /^([a-z0-9.-]+?)\.?:(\d{1,5})$/i.exec(h.trim());
  return m ? `${m[1]!.toLowerCase()}:${m[2]}` : null;
}

export interface LanDeps {
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  /**
   * The name of this computer on the network (`scutil --get LocalHostName`), without `.local`. Given: read synchronously (tests).
   * Not given: read with `scutil` in the background, on an interval, so no request ever waits for it.
   */
  localHostName?: () => string | null;
  now?: () => number;
}

function scutilName(): Promise<string | null> {
  // not macOS: the machine's own host name, first label only
  if (process.platform !== 'darwin') {
    const first = hostname().split('.')[0] ?? '';
    return Promise.resolve(/^[A-Za-z0-9-]{1,63}$/.test(first) ? first : null);
  }
  return new Promise((done) => {
    execFile('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2000 }, (err, out) => {
      const name = err ? '' : String(out).trim();
      done(/^[A-Za-z0-9-]{1,63}$/.test(name) ? name : null);
    });
  });
}

const ADDRESS_TTL_MS = 3000;
const NAME_TTL_MS = 30_000;

export interface Iface {
  address: string;
  /** The network it is on, `192.168.68.0/24`. */
  subnet: string;
  /** The interface's name (`en0`, `docker0`). */
  name: string;
  /** A virtual bridge, tunnel or VM network of this computer (isVirtualInterface). */
  virtual: boolean;
}

/**
 * This computer's addresses and name, re-read on a short cache (the Wi-Fi may change), and the host allow-list built from them.
 * `setHome` limits what is served to the home networks (CIDR list): an address of any other network is not served, not
 * allowed as a Host and not shown. Without `setHome` every private address counts (tests of the plain rules).
 */
export class Lan {
  private readonly deps: { interfaces: () => NodeJS.Dict<NetworkInterfaceInfo[]>; now: () => number };
  private readonly syncName: (() => string | null) | null;
  private addrs: { at: number; list: Iface[] } | null = null;
  private name: { at: number; value: string | null } | null = null;
  private cachedName: string | null = null;
  private first: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private home: string[] | null = null;

  constructor(deps: LanDeps = {}) {
    this.deps = { interfaces: deps.interfaces ?? networkInterfaces, now: deps.now ?? Date.now };
    this.syncName = deps.localHostName ?? null;
    if (!this.syncName) {
      const refresh = async (): Promise<void> => {
        this.cachedName = await scutilName();
      };
      this.first = refresh();
      this.timer = setInterval(() => void refresh(), NAME_TTL_MS);
      this.timer.unref();
    }
  }

  /** Resolves when the name has been read once (the start output waits for it; requests never do). */
  ready(): Promise<void> {
    return this.first;
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setHome(list: string[] | null): void {
    this.home = list;
  }
  homeNetworks(): string[] {
    return this.home ?? [];
  }

  /** Every private IPv4 address of this computer now, with its network. */
  private interfacesNow(): Iface[] {
    const now = this.deps.now();
    if (!this.addrs || now - this.addrs.at >= ADDRESS_TTL_MS) {
      const list: Iface[] = [];
      for (const [name, infos] of Object.entries(this.deps.interfaces())) {
        for (const i of infos ?? []) {
          if (!(isV4(i) && !i.internal && isPrivateIp(i.address)) || list.some((x) => x.address === i.address)) continue;
          const bits = (i.cidr ? Number(i.cidr.split('/')[1]) : NaN) || netmaskBits(i.netmask);
          const subnet = subnetOf(i.address, bits);
          if (subnet) list.push({ address: i.address, subnet, name, virtual: isVirtualInterface(name) });
        }
      }
      // a link-local address (169.254.x.x: no DHCP answer, or a direct cable) goes last: the self-check and the first pairing address are the
      // one a phone on the home network can reach (it stays in the list for a direct cable on a real interface, a USB Ethernet adapter;
      // macOS Thunderbolt Bridge is bridge0, a virtual interface here: its network counts only when named in home_networks)
      list.sort((a, b) => Number(a.address.startsWith('169.254.')) - Number(b.address.startsWith('169.254.')));
      this.addrs = { at: now, list };
    }
    return this.addrs.list;
  }

  /** Read the addresses again at the next question (the network listener re-read them: both lists stay the same). */
  invalidate(): void {
    this.addrs = null;
  }

  /** The network of this computer's interface that `address` is on, or null (the refusal notice names a network, not an address). */
  subnetFor(address: string): string | null {
    return this.interfacesNow().find((i) => inSubnet(address, i.subnet))?.subnet ?? null;
  }

  /** The networks this computer is on now (private ones of real interfaces: a virtual bridge or tunnel is not a network it is on). */
  currentSubnets(): string[] {
    return [...new Set(this.interfacesNow().filter((i) => !i.virtual).map((i) => i.subnet))];
  }

  /**
   * The private IPv4 addresses of this computer now that are on a home network (all of a real interface when no home list is set).
   * An address of a virtual interface counts only when its network is named in the home list.
   */
  addresses(): string[] {
    return this.interfacesNow().filter((i) => (this.home === null ? !i.virtual : this.isHome(i.address))).map((i) => i.address);
  }

  /** The home networks that hold an address of a virtual interface of this computer, with that interface (the start-up line warns about them). */
  virtualHomes(): { network: string; iface: string }[] {
    const out: { network: string; iface: string }[] = [];
    for (const network of this.home ?? []) {
      const i = this.interfacesNow().find((x) => x.virtual && inSubnet(x.address, network));
      if (i) out.push({ network, iface: i.name });
    }
    return out;
  }

  isHome(address: string): boolean {
    return this.home === null || this.home.some((c) => inSubnet(address, c));
  }

  /** `<name>.local` (lower case), or null. */
  localName(): string | null {
    let value: string | null;
    if (this.syncName) {
      const now = this.deps.now();
      if (!this.name || now - this.name.at >= NAME_TTL_MS) this.name = { at: now, value: this.syncName() };
      value = this.name.value;
    } else value = this.cachedName;
    return value ? `${value.toLowerCase()}.local` : null;
  }

  /** The name only counts when this computer is on a home network now (it answers on no address otherwise). */
  private nameServed(): boolean {
    return this.addresses().length > 0;
  }

  /** Every Host header value this server answers to when the network is on (lower case, no trailing dot). */
  allowedHosts(port: number): Set<string> {
    const s = new Set<string>([`127.0.0.1:${port}`, `localhost:${port}`]);
    const n = this.localName();
    if (n && this.nameServed()) s.add(`${n}:${port}`);
    for (const a of this.addresses()) s.add(`${a}:${port}`);
    return s;
  }

  hostAllowed(header: string | undefined, port: number, networkOn: boolean): boolean {
    const h = normalizeHost(header);
    if (!h) return false;
    if (!networkOn) return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
    return this.allowedHosts(port).has(h);
  }

  /** Host names without the port, the ones an Origin may carry: `http://<one of these>:<port>`. */
  originHosts(port: number): string[] {
    return [...this.allowedHosts(port)].map((h) => h.slice(0, h.lastIndexOf(':')));
  }

  /** What the owner types into a phone, without `http://`: the `.local` name first, then each address. Home networks only. */
  displayAddresses(port: number): string[] {
    const n = this.localName();
    return [...(n && this.nameServed() ? [`${n}:${port}`] : []), ...this.addresses().map((a) => `${a}:${port}`)];
  }
}

function netmaskBits(mask: string): number {
  const p = v4(mask);
  if (!p) return 24;
  let n = toInt(p);
  let bits = 0;
  while (n & 0x80000000) {
    bits++;
    n = (n << 1) >>> 0;
  }
  return bits;
}
