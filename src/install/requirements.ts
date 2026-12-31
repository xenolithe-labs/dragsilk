// What must be installed before the tracker can start: Node (the version in package.json "engines"), git, Docker that answers, and
// Docker Compose. Each problem is one plain message that says what to install. The runner is a parameter so a test needs no Docker.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The oldest Node major the code runs on (package.json "engines": ">=26"). */
export const MIN_NODE_MAJOR = 26;

export interface Probe {
  /** Run a program with arguments; resolves with its stdout, rejects when it is missing or exits non-zero. `missing` is true for ENOENT. */
  (cmd: string, args: string[]): Promise<string>;
}

export const realProbe: Probe = async (cmd, args) => {
  try {
    const r = await run(cmd, args, { timeout: 20_000 });
    return r.stdout;
  } catch (e) {
    const err = e as { code?: string | number; stderr?: string };
    const kind = err.code === 'ENOENT' ? 'missing' : 'failed';
    throw Object.assign(new Error(`${kind}: ${(err.stderr ?? '').trim().split('\n').slice(-1).join('')}`), { kind });
  }
};

const kindOf = (e: unknown): 'missing' | 'failed' => ((e as { kind?: string }).kind === 'missing' ? 'missing' : 'failed');

/** One line per unmet requirement; empty when all are met. */
export async function requirementProblems(opts: { nodeVersion?: string; probe?: Probe; needDocker?: boolean } = {}): Promise<string[]> {
  const out: string[] = [];
  const version = opts.nodeVersion ?? process.versions.node;
  const major = Number(version.split('.')[0]);
  if (!(major >= MIN_NODE_MAJOR)) out.push(`Node ${MIN_NODE_MAJOR} or newer is needed, this is Node ${version}. Install it from https://nodejs.org (or with nvm: nvm install ${MIN_NODE_MAJOR}) and open a new terminal.`);
  const probe = opts.probe ?? realProbe;
  try {
    await probe('git', ['--version']);
  } catch {
    out.push('git is not installed. Install it from https://git-scm.com/downloads (macOS: xcode-select --install), then open a new terminal.');
  }
  if (opts.needDocker === false) return out;
  try {
    await probe('docker', ['--version']);
    try {
      await probe('docker', ['info']);
    } catch {
      out.push('Docker is installed but does not answer. Start Docker Desktop (or the docker service on Linux: sudo systemctl start docker) and wait until it says it is running, then run this again.');
    }
    try {
      await probe('docker', ['compose', 'version']);
    } catch (e) {
      if (kindOf(e) !== 'missing') out.push('Docker Compose (the "docker compose" command, version 2) is not available. It comes with Docker Desktop; on Linux install the docker-compose-plugin package.');
    }
  } catch {
    out.push('Docker is not installed. The tracker keeps its records in a Neo4j database that runs in a Docker container. Install Docker Desktop from https://docs.docker.com/get-docker/ (Linux: Docker Engine), start it, then run this again.');
  }
  return out;
}

/** The text printed when something is missing (every problem, then what to do). */
export function requirementsText(problems: readonly string[]): string {
  return `Dragsilk cannot start yet:\n${problems.map((p) => `  - ${p}`).join('\n')}\nNothing was started or changed.\n`;
}
