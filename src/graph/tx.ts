// The transaction wrapper lives in src/db (the guard and the raw access are there); this re-export keeps the import path of the graph code.
export { plain, Tx, type Row } from '../db/tx.ts';
