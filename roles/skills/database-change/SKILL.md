---
name: database-change
description: Change a schema or query safely on Postgres, MySQL, SQLite or MongoDB.
---

# Database change

1. Read the current schema and the code that reads and writes the table. List both.
2. Use the project's migration tool. One migration per change, with a way back. Never edit an applied one.
3. Live data rule: expand, move, contract. Add the new column (nullable or default), write both, backfill in batches, switch reads, remove later in another release.
4. Locks: adding an index on a big table needs `CONCURRENTLY` (Postgres, outside a transaction) or online DDL (MySQL). SQLite changes many things only by rebuilding the table. MongoDB has no schema lock, so old documents keep the old shape: code must read both.
5. Queries: parameters only, never string building. Look at `EXPLAIN` for a new query on a big table. Index what you filter and sort by.
6. Related writes go in one transaction. Money and counters: update in SQL, not read-then-write.
7. Before anything that drops or rewrites data: stop, show the user the exact statement and the row count, and ask. Is there a backup?
8. Prove it: migrate up on a copy or test DB, run tests, migrate down and up again.
