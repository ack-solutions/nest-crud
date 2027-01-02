# Version comparison harness

Runs one "existing application" (entities, controllers, hooks written for 2.6.x) against
several published versions of `@ackplus/nest-crud` and the current build, sends the same
254 requests to each, and reports every result that differs.

- `harness.ts` — the application, the seed data and the request battery. Run it once per
  server version, database (`sqljs` | `postgres` | `mysql`) and mode (`nopipe` | `pipe`,
  the latter adds a global `ValidationPipe({ whitelist: true, transform: true })`).
- `client-queries.js` / `client-queries.dart` — build the same queries with whichever
  client version is installed next to them; the harness replays them.
- `diff.py` — compares the recorded results.

Set-up used for the 2.7 review (see `docs/COMPATIBILITY-2.7.md`): one directory per
server version with `@ackplus/nest-crud` at that version (the current build from
`pnpm pack`), NestJS 11.1.9, TypeORM 0.3.28; one directory per client version.

```bash
npx tsc -p tsconfig.json && node harness.js postgres pipe out-2.6.2-postgres-pipe.json <dir-with-queries-*.json>
python3 diff.py <dir-with-out-*.json>
```
