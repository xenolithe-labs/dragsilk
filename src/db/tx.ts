// A thin wrapper over a Neo4j transaction that gives back plain JavaScript values, and the one place a statement is sent.
// Every statement passes the model guard (src/db/guard.ts) first. The raw transaction is not a property: only the typed write
// helpers (src/db/write.ts, through src/db/trusted.ts) can reach it, for the one thing the guard refuses by design (a map whose
// keys the helper has checked itself).
import neo4j, { type ManagedTransaction } from 'neo4j-driver';
import { assertDeclared } from './guard.ts';

export type Row = Record<string, unknown>;

/** Integers become numbers (a value that does not fit becomes its decimal text), dates become ISO text. */
export function plain(v: unknown): unknown {
  if (neo4j.isInt(v)) return v.inSafeRange() ? v.toNumber() : v.toString();
  if (neo4j.isDateTime(v) || neo4j.isDate(v) || neo4j.isLocalDateTime(v)) return v.toString();
  if (Array.isArray(v)) return v.map(plain);
  if (neo4j.isNode(v)) return plain(v.properties);
  if (v !== null && typeof v === 'object') {
    const out: Row = {};
    for (const [k, x] of Object.entries(v)) out[k] = plain(x);
    return out;
  }
  return v;
}

/** The raw transactions, for src/db/trusted.ts only (a test over the import graph pins that). */
export const RAW = new WeakMap<Tx, ManagedTransaction>();

export class Tx {
  constructor(raw: ManagedTransaction) {
    RAW.set(this, raw);
  }
  private run(cypher: string, params: Row): Promise<{ records: { keys: PropertyKey[]; get(k: never): unknown }[] }> {
    assertDeclared(cypher);
    return RAW.get(this)!.run(cypher, params) as never;
  }
  async all(cypher: string, params: Row = {}): Promise<Row[]> {
    const r = await this.run(cypher, params);
    return r.records.map((rec) => {
      const o: Row = {};
      for (const k of rec.keys) o[String(k)] = plain(rec.get(k as never));
      return o;
    });
  }
  async one(cypher: string, params: Row = {}): Promise<Row | null> {
    return (await this.all(cypher, params))[0] ?? null;
  }
  async exec(cypher: string, params: Row = {}): Promise<void> {
    await this.run(cypher, params);
  }
}
