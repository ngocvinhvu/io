/**
 * Shared change pipeline used by both the healer and the builder:
 *   LLM proposes files → candidate worktree → bun test → smoke run on :3001 → commit → fast-forward live app.
 * Each failed attempt feeds its output back to the LLM, up to MAX_ATTEMPTS.
 */
import { config } from "../config";
import { type Job, jlog } from "../jobs";
import { complete } from "../llm";
import { ManagedProcess } from "../process";
import { childEnv, extractJson, run, sleep, tail } from "../util";
import { applyFiles, createCandidate, type FileChange, promoteCandidate, readSources, safeRelPath } from "../workspace";
import { CODER_SYSTEM } from "./prompts";

export interface ChangeResult {
  commit: string;
  summary: string;
  files: string[];
  attempts: number;
}

interface LlmChange {
  summary: string;
  files: FileChange[];
}

export async function applyChange(
  job: Job,
  opts: { goal: string; commitMessage: string; extraFiles?: FileChange[] },
): Promise<ChangeResult> {
  let feedback = "";
  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    jlog(job, `attempt ${attempt}/${config.maxAttempts}: asking LLM (${config.llm.provider}/${config.llm.model})`);
    const { files, omitted } = await readSources(config.workspace);
    const reply = await complete({ system: CODER_SYSTEM, user: buildPrompt(opts.goal, files, omitted, feedback) });
    const change = parseChange(reply);
    jlog(job, `LLM proposes: ${change.summary}\nfiles: ${change.files.map((f) => f.path).join(", ")}`);

    const dir = await createCandidate();
    applyFiles(dir, [...change.files, ...(opts.extraFiles ?? [])]);

    const test = await run([process.execPath, "test"], {
      cwd: dir,
      env: childEnv({ DATABASE_URL: config.candidateDatabaseUrl, NODE_ENV: "test" }),
      timeoutMs: 180_000,
    });
    jlog(job, `bun test → exit ${test.code}\n${tail(test.output, 3000)}`);
    if (test.code !== 0) {
      feedback = `Your previous attempt failed \`bun test\`:\n${tail(test.output)}`;
      continue;
    }

    const smoke = await smokeRun(dir);
    jlog(job, `smoke run → ${smoke.ok ? "healthy" : "FAILED"}\n${tail(smoke.log, 2000)}`);
    if (!smoke.ok) {
      feedback = `Tests passed but the server failed to start or /healthz was unhealthy:\n${tail(smoke.log)}`;
      continue;
    }

    const commit = await promoteCandidate(dir, `${opts.commitMessage}\n\n${change.summary}`);
    jlog(job, `promoted ${commit.slice(0, 8)} to live workspace (hot reload)`);
    return { commit, summary: change.summary, files: change.files.map((f) => f.path), attempts: attempt };
  }
  throw new Error(`no passing change after ${config.maxAttempts} attempts`);
}

function buildPrompt(goal: string, files: { path: string; content: string }[], omitted: string[], feedback: string) {
  const sources = files.map((f) => `<file path="${f.path}">\n${f.content}\n</file>`).join("\n\n");
  return [
    `<project>\n${sources}\n</project>`,
    omitted.length ? `Files omitted for size (exist, not shown): ${omitted.join(", ")}` : "",
    `<task>\n${goal}\n</task>`,
    feedback ? `<previous_attempt_feedback>\n${feedback}\n</previous_attempt_feedback>` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function parseChange(reply: string): LlmChange {
  const c = extractJson<LlmChange>(reply);
  if (!c || typeof c.summary !== "string" || !Array.isArray(c.files) || c.files.length === 0) {
    throw new Error("LLM reply missing summary/files");
  }
  for (const f of c.files) {
    safeRelPath(f.path);
    if (!f.delete && typeof f.content !== "string") throw new Error(`file ${f.path} has no content`);
  }
  return c;
}

/** Boot the candidate on CANDIDATE_PORT and require a healthy /healthz with no error output. */
async function smokeRun(dir: string): Promise<{ ok: boolean; log: string }> {
  const lines: string[] = [];
  const proc = new ManagedProcess("candidate", {
    cwd: dir,
    port: config.candidatePort,
    env: { DATABASE_URL: config.candidateDatabaseUrl },
    hot: false,
    autoRestart: false,
    onLine: (l) => lines.push(l),
  });
  proc.start();
  let ok = false;
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && proc.status === "running") {
      try {
        const res = await fetch(`http://127.0.0.1:${config.candidatePort}/healthz`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          ok = true;
          break;
        }
      } catch {}
      await sleep(300);
    }
    if (ok) {
      // Also make sure the home page renders.
      const home = await fetch(`http://127.0.0.1:${config.candidatePort}/`).catch(() => null);
      if (!home || home.status >= 500) ok = false;
      await sleep(500);
    }
  } finally {
    await proc.stop();
  }
  const errored = lines.some((l) => /\b\w*(Error|Exception)\b|^\s*error:/i.test(l));
  return { ok: ok && !errored, log: lines.join("\n") };
}
