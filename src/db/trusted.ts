// The one way past the model guard: a statement the typed write helpers built themselves, from labels, edge types and property
// names they checked against src/model/model.ts. Imported by src/db/write.ts only (test/db-write-guard.test.ts pins it).
import type { Row, Tx } from './tx.ts';
import { RAW, plain } from './tx.ts';

export async function runTrusted(tx: Tx, cypher: string, params: Row): Promise<Row[]> {
  const r = await RAW.get(tx)!.run(cypher, params);
  return r.records.map((rec) => Object.fromEntries(rec.keys.map((k) => [String(k), plain(rec.get(k))])));
}
