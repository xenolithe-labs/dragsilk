// `dragsilk` run as a child process with no server (the help, and the commands that fail before a server is asked).
import { execFile } from 'node:child_process';
import { tmp, TRACK } from './helpers.ts';

/** `dragsilk <args>` with no server: for the commands that answer from the help text or before any server is asked. */
export const cli = (args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> =>
  new Promise((ok) => {
    execFile(process.execPath, [TRACK, ...args], { env: { PATH: process.env['PATH'] ?? '', DRAGSILK_HOME: tmp('first-home-'), DRAGSILK_PUBLIC_BUILD: '1', ...env }, encoding: 'utf8', timeout: 60_000 }, (err, out, errText) => {
      ok({ code: err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1, out, err: errText });
    });
  });
