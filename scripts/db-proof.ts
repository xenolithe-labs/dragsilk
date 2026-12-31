// Every stop, start of a stopped container, recreate or remove proves first that the database is this data home's (review 3, integrator):
//   - the container carries this data home's label (db:up made it for this data home), or
//   - this data home's password opens the running database AND its mark is this data home's (an adopted container from before data homes:
//     db:adopt wrote the mark once it had proven the password).
// When the proof cannot be made (the database does not answer, the password is refused, the mark is missing or another's) the command
// refuses with a line that says what to do. A stopped unlabelled container can only be proven by starting it: db:up starts it, proves it, and
// stops it again when the proof fails (it never leaves running what it started).
import { existsSync } from 'node:fs';
import { readAuthFile } from '../src/db/auth.ts';
import { isAuthRefused, makeDriver } from '../src/db/driver.ts';
import { ownMarkProblem, readHomeMarker } from '../src/db/home-marker.ts';
import { HOME_LABEL, labelIsHome, type ContainerFacts, type DbEnv } from './dbenv.ts';

export type Proof = { ok: true } | { ok: false; why: 'down' | 'password' | 'mark' | 'no-password-file'; text: string };

/** The container carries this data home's label (an empty label, the code before data homes, is no label). */
export const labelledForHome = (c: Pick<ContainerFacts, 'labels'>, env: Pick<DbEnv, 'homeDir'>): boolean => {
  const label = c.labels[HOME_LABEL] ?? '';
  return label !== '' && labelIsHome(label, env.homeDir);
};

/** Prove the RUNNING database of an unlabelled container (password, then mark), waiting up to `waitMs` for it to answer. */
export async function proveDatabase(env: Pick<DbEnv, 'container' | 'boltPort' | 'authFile' | 'homeDir'>, waitMs: number): Promise<Proof> {
  const what = `the database of ${env.container}`;
  if (!existsSync(env.authFile)) return { ok: false, why: 'no-password-file', text: `this data home has no password file ${env.authFile}, so ${what} is not proven to be this data home's.` };
  const driver = makeDriver(`bolt://127.0.0.1:${env.boltPort}`, readAuthFile(env.authFile));
  try {
    for (const until = Date.now() + waitMs; ; ) {
      try {
        await driver.verifyConnectivity();
        break;
      } catch (e) {
        if (isAuthRefused(e)) return { ok: false, why: 'password', text: `${what} refused the password in ${env.authFile}, so it is not proven to be this data home's.` };
        if (Date.now() >= until) return { ok: false, why: 'down', text: `${what} does not answer on bolt ${env.boltPort}, so it is not proven to be this data home's.` };
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    const why = ownMarkProblem(await readHomeMarker(driver), env.homeDir, what);
    return why === null ? { ok: true } : { ok: false, why: 'mark', text: why };
  } finally {
    await driver.close();
  }
}
