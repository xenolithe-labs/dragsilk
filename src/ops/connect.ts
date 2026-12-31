// A direct connection to the tracker's database for the commands that work on the graph as a whole (export, backup), bound to the data
// home: a database whose mark is not this data home's is refused by every transaction (src/db/ownership.ts).
// The password is read from the password file by src/db/auth.ts and goes nowhere else.
import type { Driver } from 'neo4j-driver';
import { readAuthFile } from '../db/auth.ts';
import { makeDriver } from '../db/driver.ts';
import type { Env } from '../env.ts';
import { bindHome } from '../db/ownership.ts';

export interface Connection {
  driver: Driver;
  close: () => Promise<void>;
}

export async function connectFromEnv(env: Env): Promise<Connection> {
  const auth = readAuthFile(env.authFile);
  const driver = makeDriver(env.neo4jUri, auth);
  try {
    await driver.verifyConnectivity();
  } catch {
    await driver.close();
    throw new Error(`the tracker's database is not reachable at ${env.neo4jUri}. Start it with: pnpm db:up`);
  }
  // R3-1: every transaction of this connection proves first that the database is this data home's (its mark), or does nothing
  bindHome(driver, env.homeDir);
  return { driver, close: () => driver.close() };
}
