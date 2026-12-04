---
name: database-change
description: Change a schema or query safely on Postgres, MySQL, SQLite or MongoDB.
---

# Database change

1. Read the current schema and every caller that reads or writes the table. List both before editing.
2. Use the project's migration tool. One reversible migration per change; never edit an already-applied migration.
3. Zero-downtime rule (expand -> migrate -> contract): add nullable/default column, dual-write, backfill in bounded batches, switch reads, drop old column in a later release.
4. Locks & engine traps:
   - **Postgres:** use `CREATE INDEX CONCURRENTLY` outside a transaction on large tables; avoid `ACCESS EXCLUSIVE` locks with long backfills.
   - **MySQL:** use online DDL (`ALGORITHM=INPLACE`/`INSTANT`) where supported.
   - **SQLite:** column drops/type changes rebuild the table; keep `WAL` mode and foreign keys (`PRAGMA foreign_keys = ON`) in mind.
   - **MongoDB:** schemaless means old docs keep old shapes—readers must handle both versions.
5. Queries: parameterized bindings only, never string interpolation. Inspect `EXPLAIN` for new queries on large tables and index filter/sort keys.
6. Transactions: wrap multi-step related writes in one transaction; update counters/balances atomically in SQL (`SET qty = qty - 1`), never read-then-write.
7. Destructive operations (`DROP`, `TRUNCATE`, `DELETE` without narrow `WHERE`): stop, show the exact statement and affected row count, confirm backup, and ask first.
8. Verify: run migrate up on a test DB, run tests, migrate down and up again cleanly.
