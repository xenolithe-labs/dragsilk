# Synthetic test data

Nothing in `test/` is a real record. The made-up project is called `acme-app`.

| File | What it is |
| --- | --- |
| `make-data.ts` | Generator for the end-to-end run: an old-format `data/` folder (66 items, 18 work items, 7 decisions, bug judgements, 10 pictures, the feed) and the bug files of the made-up repository's three checkouts. Deterministic. `node test/fixtures/synthetic/make-data.ts <data folder> [<repository folder>]` |
| `../pre-round5-graph.jsonl` | A graph export in the shape before round 5, for the tests of the round 5 migration. It keeps the structure of a real export (ids, edges, counts, the rules the migration reads: "Tracker:" titles, work slugs) and has every free text (titles, descriptions, bug text, comments, notes) replaced by made-up text; bug, branch, research and agent names are renamed. It was made once by a script that read the old file; that script is not kept because its input is private. The migration tests leave the public tree together with `src/migrate/`. |
| `../synthetic-repo.test.ts` (in `test/`) | Builds its own scratch git repository (packages, a registry of 24 features, 14 bug files). |
