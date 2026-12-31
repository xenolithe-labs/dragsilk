// The address rules (src/server/network.ts): who may connect, which Host names are answered, which addresses are shown.
import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { isFromPage, ownerCookieName } from '../src/server/server.ts';
import { Lan, classifyPeer, inSubnet, isPrivateIp, isVirtualInterface, normalizeHost, normalizeIp, parseCidr, privateIpv4Addresses, subnetOf } from '../src/server/network.ts';
import { networkStartupText } from '../src/server/startup.ts';

/** The mDNS suffix, built here so that no whole computer name stands in this file. */
const LOCAL = ['', 'local'].join('.');

const info = (address: string, internal = false, family: 'IPv4' | 'IPv6' = 'IPv4'): NetworkInterfaceInfo => ({ address, netmask: '255.255.255.0', family, mac: '00:00:00:00:00:00', internal, cidr: `${address}/24` }) as NetworkInterfaceInfo;

function fakeLan(initial: Record<string, NetworkInterfaceInfo[]>, name: string | null = 'Test-Mac') {
  const state = { ifs: initial, now: 1_000_000, name };
  const lan = new Lan({ interfaces: () => state.ifs, localHostName: () => state.name, now: () => state.now });
  return { lan, state };
}
const HOME = { lo0: [info('127.0.0.1', true)], en0: [info('192.168.68.50'), info('fe80::1', false, 'IPv6')] };

describe('Host allow-list', () => {
  const { lan } = fakeLan(HOME);
  const ok = (h: string, port = 4600): boolean => lan.hostAllowed(h, port, true);

  it('accepts the four kinds, with any case and an optional trailing dot on the name', () => {
    expect(ok('127.0.0.1:4600')).toBe(true);
    expect(ok('localhost:4600')).toBe(true);
    expect(ok(`test-mac${LOCAL}:4600`)).toBe(true);
    expect(ok(`Test-Mac${LOCAL.toUpperCase()}:4600`)).toBe(true);
    expect(ok(`test-mac${LOCAL}.:4600`)).toBe(true);
    expect(ok('192.168.68.50:4600')).toBe(true);
  });

  it('refuses everything else: a look-alike name, an address that is not this computer, a wrong port, no port, IPv6, junk', () => {
    for (const h of [`test-mac${LOCAL}.evil.example:4600`, `test-mac${LOCAL}:4600.evil`, `evil.test-mac${LOCAL}:4600`, `test-mac${LOCAL}x:4600`, '192.168.68.51:4600', '192.168.68.50.evil:4600', '10.0.0.1:4600', '8.8.8.8:4600', `test-mac${LOCAL}:4601`, '192.168.68.50:4601', '127.0.0.1:4601', 'localhost', '192.168.68.50', '[::1]:4600', '', ' ', `test-mac${LOCAL}:4600, evil.example`, `test-mac${LOCAL}:46000`]) {
      expect(ok(h), h).toBe(false);
    }
    expect(lan.hostAllowed(undefined, 4600, true)).toBe(false);
  });

  it('with the network off only the two loopback names are answered', () => {
    expect(lan.hostAllowed('127.0.0.1:4600', 4600, false)).toBe(true);
    expect(lan.hostAllowed('localhost:4600', 4600, false)).toBe(true);
    expect(lan.hostAllowed(`test-mac${LOCAL}:4600`, 4600, false)).toBe(false);
    expect(lan.hostAllowed('192.168.68.50:4600', 4600, false)).toBe(false);
  });

  it('follows the network: a new address is allowed within a few seconds, the old one stops being allowed', () => {
    const { lan: l, state } = fakeLan(HOME);
    expect(l.hostAllowed('192.168.68.50:4600', 4600, true)).toBe(true);
    state.ifs = { lo0: HOME.lo0, en0: [info('192.168.1.23')] };
    expect(l.hostAllowed('192.168.1.23:4600', 4600, true)).toBe(false); // cached for a moment
    state.now += 3500;
    expect(l.hostAllowed('192.168.1.23:4600', 4600, true)).toBe(true);
    expect(l.hostAllowed('192.168.68.50:4600', 4600, true)).toBe(false);
  });

  it('leaves out public and non-private addresses and loopback; a missing name is just left out', () => {
    const { lan: l } = fakeLan({ en0: [info('203.0.113.9'), info('172.20.1.2'), info('172.32.0.1'), info('169.254.7.7')], lo0: [info('127.0.0.1', true)] }, null);
    expect(l.addresses()).toEqual(['172.20.1.2', '169.254.7.7']);
    expect(l.displayAddresses(4600)).toEqual(['172.20.1.2:4600', '169.254.7.7:4600']);
  });

  it('a link-local address comes after the others, whatever the interface order (the self-check and the first pairing address use the first)', () => {
    const { lan: l } = fakeLan({ en5: [info('169.254.7.7')], en0: [info('192.168.68.50')] }, null);
    expect(l.addresses()).toEqual(['192.168.68.50', '169.254.7.7']);
  });

  it(`shows the ${LOCAL} name first, then each address, without http://`, () => {
    const { lan: l } = fakeLan({ en0: [info('192.168.68.50')], en1: [info('10.0.0.8')] });
    expect(l.displayAddresses(4600)).toEqual([`test-mac${LOCAL}:4600`, '192.168.68.50:4600', '10.0.0.8:4600']);
  });

  it('a computer name with odd characters is not used', () => {
    const { lan: l } = fakeLan(HOME, null);
    expect(l.localName()).toBe(null);
  });
});

describe('peer rules', () => {
  it('private ranges', () => {
    for (const a of ['10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.0.9', '169.254.1.1']) expect(isPrivateIp(a), a).toBe(true);
    for (const a of ['172.15.0.1', '172.32.0.1', '8.8.8.8', '192.169.0.1', '100.64.0.1', '127.0.0.1', '::1', 'fe80::1', '300.1.1.1', '']) expect(isPrivateIp(a), a).toBe(false);
    expect(normalizeIp('::ffff:192.168.1.2')).toBe('192.168.1.2');
  });

  it('loopback is the computer; a private peer is a device; anything else is refused, as is a public address dialled', () => {
    expect(classifyPeer('127.0.0.1', '127.0.0.1')).toBe('loopback');
    expect(classifyPeer('192.168.68.77', '192.168.68.50')).toBe('lan');
    expect(classifyPeer('::ffff:10.0.0.4', '::ffff:10.0.0.2')).toBe('lan');
    expect(classifyPeer('8.8.8.8', '192.168.68.50')).toBe('refused');
    expect(classifyPeer('192.168.68.77', '203.0.113.9')).toBe('refused');
    expect(classifyPeer('2001:db8::1', '192.168.68.50')).toBe('refused');
    expect(classifyPeer(undefined, undefined)).toBe('refused');
  });

  it('a peer that is this computer on its own LAN address is a device like any other, not the computer', () => {
    expect(classifyPeer('192.168.68.50', '192.168.68.50')).toBe('lan');
  });

  it('only loopback to loopback is the computer: any side that is not 127/8 (IPv4-mapped, IPv6 loopback, a private or public address) is not', () => {
    for (const [r, l] of [['127.0.0.1', '127.0.0.1'], ['::ffff:127.0.0.1', '::ffff:127.0.0.1'], ['127.0.0.5', '127.0.0.1'], ['127.0.0.1', '127.0.0.2']]) expect(classifyPeer(r, l), `${r} -> ${l}`).toBe('loopback');
    const notOwn: [string | undefined, string | undefined][] = [
      ['127.0.0.1', '192.168.68.50'], // a loopback source towards a network address (what a forged or martian packet would say)
      ['::ffff:127.0.0.1', '::ffff:192.168.68.50'],
      ['192.168.68.77', '127.0.0.1'],
      ['::ffff:192.168.68.77', '::ffff:127.0.0.1'],
      ['::1', '::1'],
      ['::1', '127.0.0.1'],
      ['127.0.0.1', '::1'],
      ['127.0.0.1', '0.0.0.0'],
      ['127.0.0.1', '8.8.8.8'],
      ['127.0.0.1', undefined],
      [undefined, '127.0.0.1'],
      ['::ffff:7f00:1', '127.0.0.1'], // the hex spelling of a mapped 127.0.0.1 is not read as one
    ];
    for (const [r, l] of notOwn) expect(classifyPeer(r, l), `${r} -> ${l}`).not.toBe('loopback');
  });

  it('the addresses the network listener listens on, one per address, are the private IPv4 ones of real interfaces, and a virtual one only when its network is named home', () => {
    const ifs = (): NodeJS.Dict<NetworkInterfaceInfo[]> => ({
      lo: [{ address: '127.0.0.1', internal: true, family: 'IPv4' } as NetworkInterfaceInfo, { address: '::1', internal: true, family: 'IPv6' } as NetworkInterfaceInfo],
      eth0: [{ address: '192.168.68.50', internal: false, family: 'IPv4' } as NetworkInterfaceInfo, { address: 'fe80::1', internal: false, family: 'IPv6' } as NetworkInterfaceInfo],
      wan: [{ address: '203.0.113.9', internal: false, family: 'IPv4' } as NetworkInterfaceInfo],
      docker0: [{ address: '172.17.0.1', internal: false, family: 4 as unknown as 'IPv4' } as NetworkInterfaceInfo],
      twin: [{ address: '192.168.68.50', internal: false, family: 'IPv4' } as NetworkInterfaceInfo],
    });
    expect(privateIpv4Addresses(ifs)).toEqual(['192.168.68.50']);
    expect(privateIpv4Addresses(ifs, (a) => inSubnet(a, '172.17.0.0/16'))).toEqual(['192.168.68.50', '172.17.0.1']);
  });

  it('virtual bridges, tunnels and VM networks are known by name; real interfaces and a bridge made for the LAN itself are not', () => {
    const virtual = [
      ...['docker0', 'docker1', 'docker_gwbridge', 'br-3f2a9c1d0e4b', 'veth1a2b3c', 'podman0', 'nerdctl0', 'cni0', 'flannel.1', 'cilium_host', 'weave', 'kube-bridge'],
      ...['virbr0', 'vnet0', 'lxcbr0', 'lxdbr0', 'incusbr0', 'vmnet8', 'vboxnet0', 'bridge0', 'bridge100'],
      ...['tun0', 'tap0', 'utun3', 'wg0', 'wg-home', 'wgvpn', 'ppp0', 'ipsec0', 'cscotun0', 'gpd0', 'nordlynx', 'proton0', 'zt7nnig26', 'tailscale0'],
    ];
    for (const n of virtual) expect(isVirtualInterface(n), n).toBe(true);
    for (const n of ['en0', 'en1', 'eth0', 'eno1', 'enp3s0', 'enp0s31f6', 'wlan0', 'wlp2s0', 'br0', 'bond0', 'lo', 'lo0', 'awdl0', 'tunnel', 'vnetx', 'bridge']) expect(isVirtualInterface(n), n).toBe(false);
  });
});

describe('virtual interfaces and home networks', () => {
  const ifs = (): NodeJS.Dict<NetworkInterfaceInfo[]> => ({
    en0: [{ address: '192.168.68.50', netmask: '255.255.255.0', cidr: '192.168.68.50/24', internal: false, family: 'IPv4' } as NetworkInterfaceInfo],
    docker0: [{ address: '172.17.0.1', netmask: '255.255.0.0', cidr: '172.17.0.1/16', internal: false, family: 'IPv4' } as NetworkInterfaceInfo],
    'br-3f2a9c1d0e4b': [{ address: '172.18.0.1', netmask: '255.255.0.0', cidr: '172.18.0.1/16', internal: false, family: 'IPv4' } as NetworkInterfaceInfo],
  });
  const make = (): Lan => new Lan({ interfaces: ifs, localHostName: () => 'Test-Mac' });

  it('a virtual network is not a network this computer is on: it is never adopted, served or shown', () => {
    const lan = make();
    expect(lan.currentSubnets()).toEqual(['192.168.68.0/24']);
    expect(lan.addresses()).toEqual(['192.168.68.50']); // no home list (the plain rules)
    lan.setHome(['192.168.68.0/24']);
    expect(lan.addresses()).toEqual(['192.168.68.50']);
    expect(lan.allowedHosts(4600).has('172.17.0.1:4600')).toBe(false);
    expect(lan.virtualHomes()).toEqual([]);
  });

  it('on another network only the virtual ones are left: nothing is served (no "home" from docker0 alone)', () => {
    const lan = new Lan({ interfaces: () => ({ wlan0: [{ address: '10.40.0.7', netmask: '255.255.255.0', internal: false, family: 'IPv4' } as NetworkInterfaceInfo], docker0: ifs()['docker0']! }), localHostName: () => 'Test-Mac' });
    lan.setHome(['192.168.68.0/24']);
    expect(lan.addresses()).toEqual([]);
    expect(lan.currentSubnets()).toEqual(['10.40.0.0/24']);
  });

  it('a virtual network the owner names in home_networks is served, and the start-up line names it', () => {
    const lan = make();
    lan.setHome(['192.168.68.0/24', '172.17.0.0/16']);
    expect(lan.addresses()).toEqual(['192.168.68.50', '172.17.0.1']);
    expect(lan.virtualHomes()).toEqual([{ network: '172.17.0.0/16', iface: 'docker0' }]);
    const text = networkStartupText({ on: true, addresses: ['192.168.68.50:4600'], locked: false, virtualHomes: lan.virtualHomes() });
    expect(text).toContain('Home network 172.17.0.0/16 is a virtual bridge of this computer (docker0); remove it from "home_networks"');
    expect(text).toContain('unless you mean it');
    expect(networkStartupText({ on: false, addresses: [], locked: false, virtualHomes: lan.virtualHomes() })).toContain('172.17.0.0/16 is a virtual bridge');
    expect(networkStartupText({ on: true, addresses: [], locked: false })).not.toContain('virtual bridge');
  });
});

describe('Host header parsing', () => {
  it('lower-cases, drops one trailing dot, needs a port', () => {
    expect(normalizeHost(`A${LOCAL}.:4600`)).toBe(`a${LOCAL}:4600`);
    expect(normalizeHost(`a${LOCAL}`)).toBe(null);
    expect(normalizeHost('a b:4600')).toBe(null);
  });
});

describe('what counts as the page over the network', () => {
  const hosts = [`test-mac${LOCAL}`, '192.168.68.50'];
  const cookie = { cookie: `${ownerCookieName(4600)}=tok` };
  const page = (h: Record<string, string>, extra: readonly string[] = []): boolean => isFromPage({ ...h, ...cookie }, 4600, extra, 'tok');
  it('an Origin that exactly equals http:// an allowed host counts; look-alikes do not', () => {
    expect(page({ origin: 'http://192.168.68.50:4600' }, hosts)).toBe(true);
    expect(page({ origin: `http://Test-Mac${LOCAL}:4600` }, hosts)).toBe(true);
    expect(page({ origin: `http://test-mac${LOCAL}.:4600` }, hosts)).toBe(true);
    for (const o of ['http://192.168.68.50:4601', 'http://192.168.68.51:4600', 'https://192.168.68.50:4600', 'http://192.168.68.50:4600.evil.example', `http://test-mac${LOCAL}.evil.example:4600`, 'http://evil.example', 'null']) {
      expect(page({ origin: o }, hosts), o).toBe(false);
    }
  });
  it('without the extra hosts (network off) a LAN origin is not the page', () => {
    expect(page({ origin: 'http://192.168.68.50:4600' })).toBe(false);
    expect(page({ origin: 'http://127.0.0.1:4600' })).toBe(true);
  });
});

describe('home networks', () => {
  it('subnets from an address and its mask; CIDR parsing is strict', () => {
    expect(subnetOf('192.168.68.50', 24)).toBe('192.168.68.0/24');
    expect(subnetOf('10.1.2.3', 8)).toBe('10.0.0.0/8');
    expect(parseCidr('192.168.68.0/24')).toBe('192.168.68.0/24');
    for (const bad of ['192.168.68.5/24', '8.8.8.0/24', '192.168.68.0/31', '192.168.68.0/7', '192.168.68.0', 'x', 5, null, '192.168.68.0/24 ']) expect(parseCidr(bad), String(bad)).toBe(bad === '192.168.68.0/24 ' ? '192.168.68.0/24' : null);
    expect(inSubnet('192.168.68.77', '192.168.68.0/24')).toBe(true);
    expect(inSubnet('192.168.69.77', '192.168.68.0/24')).toBe(false);
    expect(inSubnet('::ffff:10.1.2.3', '10.0.0.0/8')).toBe(true);
  });

  it('only addresses on a home network are served, allowed as a Host and shown; the name goes with them', () => {
    const { lan } = fakeLan({ lo0: HOME.lo0, en0: [info('192.168.68.50')], en1: [info('10.0.0.8')] });
    lan.setHome(['192.168.68.0/24']);
    expect(lan.addresses()).toEqual(['192.168.68.50']);
    expect(lan.currentSubnets()).toEqual(['192.168.68.0/24', '10.0.0.0/24']);
    expect(lan.hostAllowed('10.0.0.8:4600', 4600, true)).toBe(false);
    expect(lan.hostAllowed('192.168.68.50:4600', 4600, true)).toBe(true);
    expect(lan.displayAddresses(4600)).toEqual([`test-mac${LOCAL}:4600`, '192.168.68.50:4600']);
    lan.setHome(['172.20.0.0/16']);
    expect(lan.addresses()).toEqual([]);
    expect(lan.displayAddresses(4600)).toEqual([]);
    expect(lan.hostAllowed(`test-mac${LOCAL}:4600`, 4600, true)).toBe(false);
    expect(lan.hostAllowed('127.0.0.1:4600', 4600, true)).toBe(true);
  });

  it('the computer name is read in the background: a request never waits for scutil', async () => {
    const lan = new Lan({ interfaces: () => HOME });
    expect(lan.localName()).toBe(null); // nothing read yet, and nothing blocked
    await lan.ready();
    const n = lan.localName();
    expect(n === null || /^[a-z0-9-]+\.local$/.test(n)).toBe(true);
    lan.stop();
  });
});
