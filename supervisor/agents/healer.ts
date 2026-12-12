/** Healer: production error (from logs/healthcheck) → reproduce in a test → patch → verify → promote. */
import { type Job, startJob } from "../jobs";
import type { Incident, Observer } from "../observer";
import { applyChange } from "./pipeline";

export function heal(incident: Incident, observer: Observer): Job {
  incident.status = "healing";
  const job = startJob("heal", `Fix: ${incident.title}`, async (job) => {
    const goal = `A runtime error is happening in the live application${incident.regressed ? " (it came back after an earlier fix)" : ""}.
Find the root cause and fix it. First add or update a test in tests/ that reproduces it, so it cannot regress.

## Error (seen ${incident.count} times)
${incident.sample}

## Recent application log
${observer.recentLines("app", 80).join("\n")}`;
    try {
      const result = await applyChange(job, { goal, commitMessage: `fix: ${incident.title.slice(0, 72)}` });
      incident.status = "fixed";
      incident.fixedAt = Date.now();
      return result;
    } catch (e) {
      incident.status = "failed";
      throw e;
    }
  });
  incident.jobId = job.id;
  return job;
}
