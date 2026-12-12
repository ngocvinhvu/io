/** Runs one Bun app process (the live app or a candidate) and streams its output line by line. */
import type { Subprocess } from "bun";
import { childEnv, pipeLines } from "./util";

export interface ProcessOptions {
  cwd: string;
  port: number;
  env: Record<string, string>;
  hot: boolean;
  autoRestart: boolean;
  onLine: (line: string, stream: "stdout" | "stderr") => void;
}

export class ManagedProcess {
  status: "stopped" | "running" | "crashed" = "stopped";
  restarts = 0;
  startedAt = 0;
  private proc?: Subprocess<"ignore", "pipe", "pipe">;
  private stopping = false;

  constructor(
    readonly name: string,
    private opts: ProcessOptions,
  ) {}

  start() {
    this.stopping = false;
    const cmd = [process.execPath, ...(this.opts.hot ? ["--hot"] : []), "run", "server.ts"];
    const proc = Bun.spawn(cmd, {
      cwd: this.opts.cwd,
      env: childEnv({ ...this.opts.env, PORT: String(this.opts.port) }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.proc = proc;
    this.status = "running";
    this.startedAt = Date.now();
    pipeLines(proc.stdout, (l) => this.opts.onLine(l, "stdout"));
    pipeLines(proc.stderr, (l) => this.opts.onLine(l, "stderr"));

    proc.exited.then((code) => {
      if (this.proc !== proc || this.stopping) return;
      this.status = "crashed";
      this.opts.onLine(`[supervisor] ${this.name} exited (code ${code})`, "stderr");
      if (!this.opts.autoRestart) return;
      // Reset backoff if it ran for a while; otherwise back off exponentially up to 30s.
      if (Date.now() - this.startedAt > 30_000) this.restarts = 0;
      const delay = Math.min(30_000, 1000 * 2 ** this.restarts++);
      setTimeout(() => !this.stopping && this.start(), delay);
    });
  }

  async stop() {
    this.stopping = true;
    if (!this.proc) return;
    this.proc.kill();
    await this.proc.exited;
    this.status = "stopped";
  }
}
