// I-117: `dragsilk depends` and `dragsilk ready` (docs/protocol.md). bin/dragsilk.ts only dispatches here.
//   dragsilk depends <slug> <on-slug> [--remove]   <slug> waits for <on-slug> (or no longer does)
//   dragsilk depends <slug> [--json]               what <slug> waits for, and what waits for it
//   dragsilk ready [--json]                        what can start now, in the project of the folder (or --project / all)
import { parseArgs } from 'node:util';
import { TrackError, Usage, type Tracker } from './tracker.ts';
import { isFinished } from '../lib/ready-rule.ts';

export const DEPENDS_USAGE = `  depends <slug> <on-slug> [--remove]     <slug> waits for <on-slug> to finish (a cycle is refused); --remove takes it away
  depends <slug> [--json]                 what <slug> waits for and what waits for it, with their stage and state`;
export const READY_USAGE = `  ready [--json]      the work that can start now: queued or running, before merged, nobody holds it, every dependency finished (done, dropped, merged or later)`;

export interface DepsIo {
  say: (s: string) => void;
  /** True when a release id belongs to the project the command runs for. */
  inProject: (releaseId: string | null | undefined) => boolean;
}

interface DepT {
  id: string;
  title: string;
  stage: string;
  state: string;
  archived: boolean | null;
}
export interface ReadyT {
  id: string;
  title: string;
  stage: string;
  state: string;
  release: string | null;
  item: string | null;
  dependsOn: string[];
  unblocks: number;
}


function opts(argv: string[], json: boolean, remove: boolean) {
  try {
    return parseArgs({ args: argv, options: { ...(json ? { json: { type: 'boolean' as const } } : {}), ...(remove ? { remove: { type: 'boolean' as const } } : {}) }, allowPositionals: true, strict: true });
  } catch (e) {
    throw new Usage((e as Error).message);
  }
}

const j = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const depLine = (word: string, d: DepT): string => `  ${word} ${d.id} · ${d.stage} · ${isFinished(d) ? 'finished' : d.state} · ${d.title}`;

export async function cmdDepends(T: Tracker, argv: string[], io: DepsIo): Promise<void> {
  const { values, positionals } = opts(argv, true, true);
  const v = values as { json?: boolean; remove?: boolean };
  const slug = positionals[0];
  if (!slug || positionals.length > 2) throw new Usage(`dragsilk depends <slug> <on-slug> [--remove]   or   dragsilk depends <slug> [--json]`);
  const on = positionals[1];
  if (on === undefined) {
    if (v.remove) throw new Usage('--remove needs the work item it depends on: dragsilk depends <slug> <on-slug> --remove');
    const d = await T.read<{ works: { id: string; dependsOn: DepT[]; blocks: DepT[] }[] }>(
      `query($id: ID!) { works(where: { id: { eq: $id } }) { id dependsOn { id title stage state archived } blocks { id title stage state archived } } }`,
      { id: slug },
    );
    const w = d.works[0];
    if (!w) throw new TrackError(`unknown work item "${slug.slice(0, 80)}"`);
    const byId = (a: DepT, b: DepT): number => a.id.localeCompare(b.id);
    const dependsOn = [...w.dependsOn].sort(byId);
    const blocks = [...w.blocks].sort(byId);
    if (v.json) return void process.stdout.write(j({ id: w.id, depends_on: dependsOn.map((x) => ({ ...x, finished: isFinished(x) })), blocks: blocks.map((x) => ({ ...x, finished: isFinished(x) })) }));
    const open = dependsOn.filter((x) => !isFinished(x)).length;
    io.say(`${w.id}: depends on ${dependsOn.length}${dependsOn.length ? ` (${open} open)` : ''}, blocks ${blocks.length}`);
    for (const x of dependsOn) io.say(depLine('depends on', x));
    for (const x of blocks) io.say(depLine('blocks    ', x));
    return;
  }
  if (v.json) throw new Usage('--json goes with the read: dragsilk depends <slug> --json');
  const remove = v.remove === true;
  const r = await T.write({
    command: `depends ${slug} ${on}${remove ? ' --remove' : ''}`,
    mutation: remove ? 'removeDependency' : 'addDependency',
    variables: { id: slug, on },
    by: null,
    byFromWork: slug,
  });
  if (!r.queued) io.say(r.done.change ? r.done.change.summary : (r.done.message ?? `${slug}: unchanged`));
}

export async function cmdReady(T: Tracker, argv: string[], io: DepsIo): Promise<void> {
  const { values, positionals } = opts(argv, true, false);
  if (positionals.length > 0) throw new Usage('dragsilk ready [--json]');
  const d = await T.read<{ readyWork: ReadyT[] }>(`{ readyWork { id title stage state release item dependsOn unblocks } }`);
  const rows = d.readyWork.filter((w) => io.inProject(w.release));
  if ((values as { json?: boolean }).json) return void process.stdout.write(j(rows.map((w) => ({ id: w.id, title: w.title, stage: w.stage, state: w.state, release: w.release, item: w.item, depends_on: w.dependsOn, unblocks: w.unblocks }))));
  if (rows.length === 0) return io.say('(nothing is ready: every open work item is held, waiting, or waits for another)');
  const table = rows.map((w) => [w.id, w.release ?? '', w.stage, w.state, w.item ?? '-', w.unblocks > 0 ? `unblocks ${w.unblocks}` : '', w.title]);
  const width = table[0]!.map((_, i) => Math.max(...table.map((r) => (r[i] ?? '').length)));
  io.say(table.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(width[i]!))).join('  ')).join('\n'));
}
