# App conventions (read by the LLM agents)

This app is edited at runtime by the healer and builder agents. Keep it simple and conventional.

## Stack
- Bun + TypeScript, no build step. `server.ts` is the entry point, hot-reloaded by the supervisor.
- HTTP: `Bun.serve({ routes })`. Add API routes under `/api/...` in `server.ts`, or in `routes/*.ts`
  modules that `server.ts` imports and spreads into `routes`.
- Frontend: `public/index.html` is served at `/` via an HTML import. Bun bundles the `<script type="module">`
  and CSS it references automatically. Plain DOM + TypeScript; no frameworks unless already present.
- Do not add npm dependencies.

## Data
- Always use `db.ts`: `db.collection<T>("name")` with `find(filter)`, `get(id)`, `insert(doc)`,
  `update(id, patch)`, `remove(id)`. It runs on SQLite, Postgres or MongoDB depending on `DATABASE_URL`,
  so never write engine-specific SQL in features.
- Collection and filter field names: lowercase letters, digits, underscore.
- Documents are JSON; store dates as ISO strings.

## Required
- `GET /healthz` must stay and return 200.
- Unexpected errors: let them throw; `Bun.serve`'s `error()` handler logs them for the observer.
- Every feature or fix needs tests in `tests/*.test.ts` using `bun:test`. Test against
  `openDb("sqlite://:memory:")` or by calling route handlers; tests must not need a running server.

## Layout
```
server.ts        entry + routes
db.ts            database abstraction (do not change its public API without updating all callers)
public/          frontend (index.html, main.ts, style.css)
tests/           bun:test files
docs/prd/        approved PRDs (written by the builder)
```
