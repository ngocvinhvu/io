/** Minimal job registry. Code-changing jobs run one at a time (they share the candidate worktree). */

export interface Job {
  id: string;
  kind: "prd" | "build" | "heal";
  title: string;
  status: "queued" | "running" | "succeeded" | "failed";
  log: string[];
  result?: unknown;
  error?: string;
  createdAt: number;
  finishedAt?: number;
}

const jobs: Job[] = [];
let chain: Promise<unknown> = Promise.resolve();

export function startJob(
  kind: Job["kind"],
  title: string,
  fn: (job: Job) => Promise<unknown>,
  { exclusive = true } = {},
): Job {
  const job: Job = { id: Bun.randomUUIDv7(), kind, title, status: "queued", log: [], createdAt: Date.now() };
  jobs.unshift(job);
  if (jobs.length > 100) jobs.pop();

  const exec = async () => {
    job.status = "running";
    jlog(job, `started: ${title}`);
    try {
      job.result = await fn(job);
      job.status = "succeeded";
      jlog(job, "done");
    } catch (e) {
      job.error = (e as Error)?.message ?? String(e);
      job.status = "failed";
      jlog(job, `FAILED: ${job.error}`);
    } finally {
      job.finishedAt = Date.now();
    }
  };
  if (exclusive) chain = chain.then(exec);
  else exec();
  return job;
}

export function jlog(job: Job, msg: string) {
  job.log.push(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
  console.log(`[job:${job.kind}:${job.id.slice(-6)}] ${msg.split("\n")[0]}`);
}

export const listJobs = () => jobs.map(({ log, result, ...rest }) => rest);
export const getJob = (id: string) => jobs.find((j) => j.id === id);
