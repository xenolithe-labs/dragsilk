// What the server says when it cannot listen: who holds the port (another server of this tool, and whether it serves this data folder), and what to set.
import { SETTINGS_FILE } from '../env.ts';
import { INFO_PATH } from './info.ts';

/** Who answers on a port of this computer, from its information endpoint. */
export type PortHolder = { kind: 'this-home' } | { kind: 'other-home' } | { kind: 'dragsilk-unknown-home' } | { kind: 'other' };

/** Ask GET /api/info on `port`: a server of this tool says its name and the id of the data folder it serves. Anything else (or nothing) is "other". */
export async function portHolder(port: number, homeId: string, probeMs = 1500): Promise<PortHolder> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${INFO_PATH}`, { signal: AbortSignal.timeout(probeMs), redirect: 'error' });
    if (res.status !== 200) return { kind: 'other' };
    const j = (await res.json()) as { name?: unknown; dataHome?: { id?: unknown } };
    if (j.name !== 'Dragsilk') return { kind: 'other' };
    const id = j.dataHome?.id;
    return typeof id !== 'string' ? { kind: 'dragsilk-unknown-home' } : id === homeId ? { kind: 'this-home' } : { kind: 'other-home' };
  } catch {
    return { kind: 'other' };
  }
}

const HOLDER_TEXT: Record<PortHolder['kind'], string> = {
  'this-home': 'another server of this tool that serves THIS data folder (stop it first, or just use it)',
  'other-home': 'another server of this tool that serves a DIFFERENT data folder',
  'dragsilk-unknown-home': 'another server of this tool (it does not say which data folder it serves)',
  other: 'a program that is not this tool (or that does not answer)',
};

/**
 * The refusal when no port could be taken. `first` is the port asked for, `last` the end of the range tried (equal to `first` outside 4600 to 4610).
 * Names the holder of the first port and the two ways to choose another: the variable and the setting.
 */
export async function portBusyMessage(first: number, last: number, homeId: string): Promise<string> {
  const holder = await portHolder(first, homeId);
  const where = last > first ? `no free port from ${first} to ${last}` : `port ${first} is not free`;
  const how = `Choose another port: set DRAGSILK_PORT (1024 to 65535; then \`dragsilk\` needs DRAGSILK_URL=http://127.0.0.1:<port>) or "port" in ${SETTINGS_FILE} (4600 to 4610).`;
  return `${where}. Port ${first} is held by ${HOLDER_TEXT[holder.kind]}. ${how}`;
}
