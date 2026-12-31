// The page's calls for network access, pairing and devices (API.md, "Network, pairing and devices"). Plain JSON; the secrets of an
// offer (the code and the link) are returned to the caller and never logged or stored here.
import { useEffect, useState } from 'react';
import { ApiError, leaveIfNotPaired } from './graph.ts';

export interface SelfCheck {
  result: 'reachable' | 'not_reachable' | 'no_network' | 'off' | 'other_network';
  address: string | null;
  checkedAt: string;
}
export interface NetworkStatus {
  on: boolean;
  state: 'home' | 'off' | 'other_network' | 'no_network';
  subnets: string[];
  homeNetworks: string[];
  locked: boolean;
  saved: boolean;
  port: number;
  addresses: string[];
  selfCheck: SelfCheck | null;
  lastNetworkRequestAt: string | null;
}
export interface OfferStatus {
  state: 'none' | 'pending' | 'paired' | 'expired' | 'cancelled';
  id: string | null;
  expiresAt: string | null;
  triesLeft: number | null;
  device: { name: string; at: string } | null;
  codeDead: boolean;
}
export interface MadeOffer {
  id: string;
  code: string;
  expiresAt: string;
  addresses: string[];
  qrSvg: string;
}
export interface Device {
  id: string;
  name: string;
  pairedAt: string;
  lastSeen: string;
  lastAddress: string;
}
export type ThisPhone = { paired: false } | { paired: true; device: { name: string; pairedAt: string; lastSeen: string; lastAddress: string }; host: string | null };

/* eslint-disable @typescript-eslint/no-explicit-any */
async function call<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify(body) });
  } catch {
    throw new ApiError('The tracker server cannot be reached.', 0, 'SERVER_GONE');
  }
  let j: any = null;
  try {
    j = JSON.parse(await res.text());
  } catch {
    j = null;
  }
  leaveIfNotPaired(res.status, j);
  if (!res.ok || j === null) {
    const code = String(j?.errors?.[0]?.extensions?.code ?? '');
    throw new ApiError(String(j?.error ?? j?.errors?.[0]?.message ?? `The server answered ${res.status}.`), res.status, code);
  }
  return j as T;
}

export const getThisPhone = (): Promise<ThisPhone> => call('/api/this-phone');
export const renameThisPhone = (name: string) => call<{ ok: true; device: Device }>('/api/this-phone/rename', { name });
export const forgetThisPhone = () => call<{ ok: true }>('/api/this-phone/forget', {});

export const getNetwork = (): Promise<NetworkStatus> => call('/api/network');
export const setNetwork = (on: boolean): Promise<NetworkStatus> => call('/api/network', { on });
export const checkNetwork = (): Promise<NetworkStatus> => call('/api/network/check', {});
export const homeNetwork = (change: { add: string } | { remove: string }): Promise<NetworkStatus> => call('/api/network/home', change);
export const getOffer = (): Promise<OfferStatus> => call('/api/pairing/offer');
export async function makeOffer(): Promise<MadeOffer> {
  const r = await call<any>('/api/pairing/offer', {});
  return { id: String(r.id), code: String(r.code), expiresAt: String(r.expiresAt), addresses: Array.isArray(r.addresses) ? r.addresses.map(String) : [], qrSvg: String(r.qr?.svg ?? '') };
}
export const cancelOffer = () => call<{ ok: true }>('/api/pairing/cancel', {});
export const getDevices = async (): Promise<Device[]> => (await call<{ devices: Device[] }>('/api/devices')).devices;
export const renameDevice = (id: string, name: string) => call<{ ok: true }>('/api/devices/rename', { id, name });
export const forgetDevice = (id: string) => call<{ ok: true }>('/api/devices/forget', { id });

/** True while network access is on (the settings turned it on): the menu offers "Open on your phone" only then; the page stays reachable by its address. Asked again on every navigation. */
export function useNetworkOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let dead = false;
    const ask = (): void => {
      getNetwork().then(
        (n) => !dead && setOn(n.on),
        () => !dead && setOn(false),
      );
    };
    ask();
    window.addEventListener('hashchange', ask);
    return () => {
      dead = true;
      window.removeEventListener('hashchange', ask);
    };
  }, []);
  return on;
}
