# io

> A self-aware application runtime that heals itself from its own logs and grows new features from plain-language requests.

## Why "io"?

**Io** is the innermost of Jupiter's four large Galilean moons, which Galileo Galilei discovered in 1610. Like everything in our solar system, it travels through the Milky Way. It is the most volcanically active body known: hundreds of active volcanoes keep covering its surface with fresh lava, so Io has almost no impact craters. Its landscape is always being rebuilt.

That activity comes from outside forces. Io is locked in an orbital resonance with Europa and Ganymede, so its orbit never becomes perfectly circular. As Io moves closer to Jupiter and then farther away, Jupiter's gravity squeezes and flexes the moon, and that tidal friction heats its interior.

This project follows the same idea:

| Io | This application |
|---|---|
| Jupiter's tidal pull keeps the interior active | An LLM keeps the codebase evolving |
| The resonance with Europa and Ganymede repeats on every orbit | The supervisor runs the same loop every time: observe, patch, test, promote |
| Volcanoes resurface the moon continuously | Changes are committed and hot-reloaded into the running app |
| Fresh lava erases impact craters | The healer turns production errors (the "craters") into fixes with regression tests |
| The surface keeps changing, but Io stays the same world | Every change is a git commit you can revert; the app keeps its identity and its data |

An io app never stays frozen. It watches itself, repairs its own damage, and reshapes itself when someone asks for something new, while staying a stable, recognizable system.

## What it does

- **Self-healing.** The observer reads the app's logs and runs healthchecks. It groups identical errors into *incidents*. The healer agent asks the LLM for a fix plus a test that reproduces the error, checks the patch in an isolated candidate, and promotes it to the live app only when everything passes.
- **Self-developing.** You describe a feature in plain language in the Control UI. The LLM drafts a PRD, which you review and edit. The builder agent then implements it with tests, verifies it, and promotes it.
- **One lightweight image.** Bun and git only, about 100 MB. You pick the database with `DATABASE_URL`: SQLite on a persistent volume, Postgres, or MongoDB.

```
┌──────────────────────── Pod ────────────────────────┐
│ Supervisor (PID 1, supervisor/main.ts)              │
│  ├─ App process (:3000)  ← bun --hot /workspace     │
│  ├─ Candidate (:3001)    ← git worktree, test patch │
│  ├─ Observer: logs → incidents, healthcheck         │
│  ├─ Healer:  incident → patch + test → promote      │
│  ├─ Builder: request → PRD → code + test → promote  │
│  └─ Control UI (:7000)                              │
│ LLM gateway: Anthropic SDK | OpenAI-compatible      │
└──────── PVC: /workspace (git) + /data (DB) ─────────┘
```

### How a change goes live

1. The LLM receives the source (every git-tracked text file) and the task. It returns JSON `{summary, files[]}` containing the full content of each file it changes.
2. The supervisor creates a fresh **git worktree** from `HEAD` and writes those files into it.
3. It runs `bun test` against an isolated database, `CANDIDATE_DATABASE_URL`, which is in-memory SQLite by default.
4. **Smoke run:** the candidate starts on `:3001`. `/healthz` and `/` must respond correctly, and the log must contain no errors.
5. If all checks pass, the change is committed and fast-forwarded (`git merge --ff-only`) into `/workspace`. The running app, started with `bun --hot`, reloads it without restarting.
6. If a check fails, its output goes back to the LLM for another attempt, up to `MAX_ATTEMPTS`.

Every change is a commit, so you can revert it from the **History** tab. Approved PRDs are stored next to the code they produced, in `docs/prd/`.

## Getting started

### Run locally

Requirements: [Bun](https://bun.sh) 1.2 or later, and git.

```bash
git clone https://github.com/ngocvinhvu/io.git
cd io
bun install && (cd app && bun install)
cp .env.example .env    # set ANTHROPIC_API_KEY (or configure the openai provider) and CONTROL_TOKEN
bun run dev
```

- App: http://localhost:3000
- Control UI: http://localhost:7000

If port 3000 or 7000 is already in use, set `APP_PORT`, `CANDIDATE_PORT` or `CONTROL_PORT` in `.env`.

Runtime state lives in `.runtime/`: `workspace/` is the git repository of the live app, and `data/` holds the database. Delete `.runtime/` to start over from the seed app.

To run the seed app's tests:

```bash
bun run test
```

### Run with Docker

```bash
docker compose up --build                     # SQLite on a volume
docker compose --profile postgres up --build  # also starts Postgres; set DATABASE_URL in .env
docker compose --profile mongo up --build     # also starts MongoDB;  set DATABASE_URL in .env
```

The Control UI is bound to `127.0.0.1:7000` on the host.

### Run on Kubernetes

```bash
kubectl create secret generic self-aware-secrets \
  --from-literal=ANTHROPIC_API_KEY=... --from-literal=CONTROL_TOKEN=...
kubectl apply -f k8s/self-aware-app.yaml
kubectl port-forward svc/self-aware-control 7000:7000   # open the Control UI
```

The manifest creates two PVCs (`/workspace` and `/data`) and a single-replica Deployment. The Control UI stays cluster-internal. Before you apply it, replace the `image:` value with your own build.

### Using the Control UI

- **Build:** describe a feature, click **Draft PRD**, edit the PRD, then click **Implement PRD**.
- **Incidents:** errors grouped from the logs. Click **Heal** to fix one manually, or switch on **auto-heal** in the header.
- **Jobs:** the step-by-step log of each heal or build, including test output.
- **Logs:** the live output of the app.
- **History:** the commits of the live app. **Revert** rolls a change back.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `LLM_PROVIDER` | `anthropic` | `anthropic` (Claude, official SDK) or `openai` (any OpenAI-compatible endpoint: GPT, vLLM, Ollama…) |
| `LLM_MODEL` | `claude-opus-5-5` for anthropic | Model to use |
| `LLM_EFFORT` | `high` | Anthropic effort level: `low` to `max` |
| `LLM_BASE_URL`, `LLM_API_KEY` | | For the `openai` provider |
| `ANTHROPIC_API_KEY` | | For the `anthropic` provider |
| `DATABASE_URL` | `sqlite://$DATA_DIR/app.db` | `sqlite://…`, `postgres://…` or `mongodb://…` |
| `CANDIDATE_DATABASE_URL` | `sqlite://:memory:` | Database used while testing patches |
| `CONTROL_TOKEN` | | **Required when deployed.** Sent as the `x-control-token` header |
| `AUTO_HEAL` | `true` | Heal automatically when an error repeats `HEAL_THRESHOLD` times |
| `HEAL_THRESHOLD` | `2` | Occurrences of an error before auto-heal starts |
| `MAX_ATTEMPTS` | `3` | LLM attempts allowed per change |
| `APP_PORT`, `CANDIDATE_PORT`, `CONTROL_PORT` | `3000`, `3001`, `7000` | Ports |
| `CONTEXT_CHAR_LIMIT` | `400000` | Maximum number of source characters sent to the LLM |

## Project layout

```
supervisor/          control plane (never edited by the LLM)
  main.ts            PID 1: seeds the workspace, runs the app, connects the observer to the healer
  process.ts         runs and restarts the app and candidate processes
  observer.ts        log ring buffer, error signatures, incidents, healthcheck
  workspace.ts       git: seeding, worktrees, promotion, history, revert
  llm.ts             LLM gateway
  agents/            pipeline.ts (shared change flow), healer.ts, builder.ts, prompts.ts
  control.ts, ui/    Control UI and API
app/                 seed application, copied into /workspace on first boot
  server.ts, db.ts, public/, tests/
  AGENTS.md          conventions the LLM follows when editing the app
```

## Security and limitations

- The Control UI and the agents **run code generated by the LLM** inside the pod. Always set `CONTROL_TOKEN`, and never expose port 7000 publicly.
- The app process does not receive the supervisor's secrets (LLM API keys and `CONTROL_TOKEN`).
- The LLM **cannot add npm dependencies**, because the pod never runs `bun install` at runtime.
- The whole source is sent to the LLM, up to `CONTEXT_CHAR_LIMIT`. Larger apps will need a step that picks only the relevant files.
- Run a single replica: the workspace is a git repository that is edited in place.

## License

Apache-2.0
