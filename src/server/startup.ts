// What `pnpm start` prints about the network. Nothing secret: the QR code is the plain address, never a pairing token.
import { SETTINGS_FILE } from '../env.ts';
import { qrMatrix, qrTerminal } from '../lib/qr.ts';

/**
 * Is the network listener on at start? DRAGSILK_NETWORK wins, then `network_access` in the settings file; with neither the answer is NO: a new
 * installation listens on 127.0.0.1 only (W256: the phone route ships switched off).
 */
export const networkWanted = (fromEnv: boolean | null, config: { network_access?: boolean | undefined }): boolean => fromEnv ?? config.network_access ?? false;

export interface StartupInfo {
  on: boolean;
  /** Addresses in display order without http://, `.local` name first (empty when there is none). */
  addresses: string[];
  /** DRAGSILK_NETWORK decides, the switch cannot. */
  locked: boolean;
  /** Networks that became home at this start (first start with an empty list). */
  adopted?: string[];
  /** The private networks this computer is on now when none of them is a home network (nothing is served to the network). */
  otherNetworks?: string[];
  /** Home networks that are a virtual bridge or tunnel of this computer (Lan.virtualHomes): an older start may have adopted them. */
  virtualHomes?: { network: string; iface: string }[];
}

/** One line per home network that is a virtual bridge or tunnel of this computer. Nothing is removed by itself: the owner may mean it. */
export function virtualHomeLines(list: readonly { network: string; iface: string }[] = []): string[] {
  return list.map((v) => `Home network ${v.network} is a virtual bridge of this computer (${v.iface}); remove it from "home_networks" in ${SETTINGS_FILE} unless you mean it: containers and virtual machines on it can open the pairing page.`);
}

export function networkStartupText(i: StartupInfo): string {
  const notices = virtualHomeLines(i.virtualHomes);
  if (!i.on) {
    return [
      ...notices,
      'Network access is OFF: only this computer can open the tracker.',
      `To let a phone on your home Wi-Fi open it: ${i.locked ? 'start with DRAGSILK_NETWORK=1' : 'turn the switch on in the tracker ("Open on your phone"), or set "network_access": true in ' + SETTINGS_FILE}.`,
      '',
    ].join('\n');
  }
  const lines: string[] = [...notices];
  if (i.adopted && i.adopted.length > 0) lines.push(`First start with network access on: ${i.adopted.join(', ')} is now your home network (saved as "home_networks" in ${SETTINGS_FILE}). The tracker opens only to home networks.`);
  if (i.otherNetworks && i.otherNetworks.length > 0) {
    return [
      ...lines,
      `Network access is ON, but this computer is on a different network (${i.otherNetworks.join(', ')}). The tracker is not open to it: only this computer can open the tracker now.`,
      `To open it to this network too, press "Open on your phone" in the tracker on this computer and add the network, or add it to "home_networks" in ${SETTINGS_FILE}.`,
      '',
    ].join('\n');
  }
  if (i.addresses.length === 0) {
    lines.push('Network access is ON, but this computer has no address on a home network right now (is Wi-Fi connected?).');
  } else {
    lines.push('Network access is ON. A phone on the same Wi-Fi opens the tracker at:');
    i.addresses.forEach((a, n) => lines.push(`  ${a}${n === 0 && a.includes('.local') ? '   (try this first)' : n === 1 || (n === 0 && !a.includes('.local')) ? '   (if the first does not open)' : ''}`));
  }
  lines.push(
    'To pair a phone: open the tracker on this computer and press "Open on your phone".',
    'macOS may ask once whether "node" may accept incoming network connections. Click Allow, or phones cannot reach the tracker.',
    `To switch network access off: use the switch in the tracker, or set "network_access": false in ${SETTINGS_FILE}, or start with DRAGSILK_NETWORK=0.`,
  );
  if (i.addresses.length > 0) lines.push('', 'The address as a QR code (it only opens the pairing page; it holds no secret):', qrTerminal(qrMatrix(`http://${i.addresses[0]}`)));
  lines.push('');
  return lines.join('\n');
}
