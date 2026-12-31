// The ways to reach the database from outside src/db: a read or a write transaction that hands out the GUARDED Tx. No other file
// opens a session (test/db-write-guard.test.ts reads the code and fails when one does). A driver bound to a data home (src/db/ownership.ts)
// proves the data home's mark at the start of every one of these transactions, on the connection the transaction uses (R3-1).
import type { Driver } from 'neo4j-driver';
import neo4j from 'neo4j-driver';
import { assertReadOnly } from './guard.ts';
import { proveOwner } from './ownership.ts';
import { Tx, type Row } from './tx.ts';

/** Rows with the driver's own values (integers stay integers): for the export, which must tell a whole number from a float. */
export type RawRows = { keys: PropertyKey[]; get(key: string): unknown }[];

/** A read-only reader that gives the driver's own values, in one read transaction (one moment of the graph). Writes are refused. */
export async function withReadRaw<T>(driver: Driver, fn: (q: (cypher: string, params?: Row) => Promise<RawRows>) => Promise<T>): Promise<T> {
  const session = driver.session({ defaultAccessMode: neo4j.session.READ });
  try {
    return await session.executeRead(async (raw) => {
      await proveOwner(driver, raw);
      return fn(async (cypher, params = {}) => {
        assertReadOnly(cypher);
        return (await raw.run(cypher, params)).records as unknown as RawRows;
      });
    });
  } finally {
    await session.close();
  }
}

export async function withRead<T>(driver: Driver, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const session = driver.session();
  try {
    return await session.executeRead(async (raw) => {
      await proveOwner(driver, raw);
      return fn(new Tx(raw));
    });
  } finally {
    await session.close();
  }
}

export async function withWrite<T>(driver: Driver, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const session = driver.session();
  try {
    return await session.executeWrite(async (raw) => {
      await proveOwner(driver, raw);
      return fn(new Tx(raw));
    });
  } finally {
    await session.close();
  }
}

/** One guarded statement in its own transaction (a Meta property, a counter). */
export function runOne(driver: Driver, cypher: string, params: Row = {}): Promise<void> {
  return withWrite(driver, (tx) => tx.exec(cypher, params));
}
