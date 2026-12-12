import { resolve } from "node:path";

const env = process.env;
const root = resolve(import.meta.dir, "..");
const toUrlPath = (p: string) => p.replace(/\\/g, "/");

const dataDir = resolve(env.DATA_DIR ?? resolve(root, ".runtime/data"));
const provider = (env.LLM_PROVIDER ?? "anthropic") as "anthropic" | "openai";

export const config = {
  /** Pristine copy of the app shipped in the image; copied into the workspace on first boot. */
  seedDir: resolve(env.SEED_DIR ?? resolve(root, "app")),
  /** Live, git-versioned app source (PVC). The running app hot-reloads from here. */
  workspace: resolve(env.WORKSPACE_DIR ?? resolve(root, ".runtime/workspace")),
  /** Scratch git worktree where candidate patches are tested before promotion. */
  candidateDir: resolve(env.CANDIDATE_DIR ?? resolve(root, ".runtime/candidate")),
  dataDir,

  appPort: Number(env.APP_PORT ?? 3000),
  candidatePort: Number(env.CANDIDATE_PORT ?? 3001),
  controlPort: Number(env.CONTROL_PORT ?? 7000),
  /** Required in production: the Control UI can rewrite and run code. */
  controlToken: env.CONTROL_TOKEN ?? "",

  /** sqlite://<path> | postgres://... | mongodb://... */
  databaseUrl: env.DATABASE_URL ?? `sqlite://${toUrlPath(dataDir)}/app.db`,
  /** Isolated DB for candidate tests/smoke runs, so patches never touch real data. */
  candidateDatabaseUrl: env.CANDIDATE_DATABASE_URL ?? "sqlite://:memory:",

  llm: {
    provider,
    model: env.LLM_MODEL ?? (provider === "anthropic" ? "claude-opus-5-5" : ""),
    /** OpenAI-compatible base URL (GPT, vLLM, Ollama, LiteLLM...). Ignored for provider=anthropic. */
    baseUrl: env.LLM_BASE_URL ?? "https://api.openai.com/v1",
    apiKey: env.LLM_API_KEY ?? "",
    /** Anthropic effort: low | medium | high | xhigh | max */
    effort: (env.LLM_EFFORT ?? "high") as "low" | "medium" | "high" | "xhigh" | "max",
  },

  autoHeal: env.AUTO_HEAL !== "false",
  /** Occurrences of the same error signature before the healer kicks in. */
  healThreshold: Number(env.HEAL_THRESHOLD ?? 2),
  /** LLM attempts per change (each failed attempt feeds its test output back). */
  maxAttempts: Number(env.MAX_ATTEMPTS ?? 3),
  /** Upper bound on source characters sent to the LLM per request. */
  contextCharLimit: Number(env.CONTEXT_CHAR_LIMIT ?? 400_000),
};

export const runtime = { autoHeal: config.autoHeal };
