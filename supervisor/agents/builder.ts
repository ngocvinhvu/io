/** Builder: natural language → PRD (human-reviewable) → code change → verify → promote. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config";
import { type Job, jlog, startJob } from "../jobs";
import { complete } from "../llm";
import { git } from "../workspace";
import { applyChange } from "./pipeline";
import { PRD_SYSTEM } from "./prompts";

export function draftPrd(request: string): Job {
  return startJob(
    "prd",
    `PRD: ${request.slice(0, 80)}`,
    async (job) => {
      const fileList = await git(config.workspace, "ls-files");
      let agents = "";
      try {
        agents = readFileSync(join(config.workspace, "AGENTS.md"), "utf8");
      } catch {}
      const prd = await complete({
        system: PRD_SYSTEM,
        user: `<files>\n${fileList}\n</files>\n\n<agents_md>\n${agents}\n</agents_md>\n\n<request>\n${request}\n</request>`,
        maxTokens: 16000,
      });
      jlog(job, "PRD drafted");
      return { prd: prd.trim() };
    },
    { exclusive: false },
  );
}

export function implementPrd(prd: string): Job {
  const title = prd.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "new feature";
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "feature";
  const prdPath = `docs/prd/${new Date().toISOString().slice(0, 10)}-${slug}.md`;
  return startJob("build", `Build: ${title}`, (job) =>
    applyChange(job, {
      goal: `Implement this PRD completely, including tests for every acceptance criterion.\n\n${prd}`,
      commitMessage: `feat: ${title.slice(0, 72)}`,
      // The approved PRD is versioned with the code it produced.
      extraFiles: [{ path: prdPath, content: prd }],
    }),
  );
}
