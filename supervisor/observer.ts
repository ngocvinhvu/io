/** Collects app logs, groups errors into incidents by signature, and runs a healthcheck. */

export interface LogLine {
  ts: number;
  source: string;
  stream: "stdout" | "stderr";
  text: string;
}

export interface Incident {
  id: string;
  title: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
  sample: string;
  status: "open" | "healing" | "fixed" | "failed" | "ignored";
  fixedAt?: number;
  jobId?: string;
  regressed?: boolean;
}

const ERROR_RE = /\b\w*(Error|Exception)\b|^\s*error:|\b(unhandled|uncaught|panic|fatal)\b/i;
const CONTINUATION_RE = /^\s+at\s|^\s{2,}\S|^\s*\d+\s*\|/;
const MAX_LINES = 2000;

export class Observer {
  private lines: LogLine[] = [];
  readonly incidents = new Map<string, Incident>();
  private pending: { source: string; lines: string[]; timer: Timer } | null = null;
  private listeners: ((i: Incident) => void)[] = [];
  private healthFailures = 0;

  onIncident(fn: (i: Incident) => void) {
    this.listeners.push(fn);
  }

  push(source: string, stream: "stdout" | "stderr", text: string) {
    this.lines.push({ ts: Date.now(), source, stream, text });
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);

    if (this.pending && this.pending.source === source && CONTINUATION_RE.test(text)) {
      this.pending.lines.push(text);
      return;
    }
    if (ERROR_RE.test(text)) {
      this.flush();
      // Bun prints source context lines *before* the error line; keep a few of them.
      const before = this.recentLines(source, 6).slice(0, -1).filter((l) => CONTINUATION_RE.test(l));
      this.pending = {
        source,
        lines: [...before, text],
        timer: setTimeout(() => this.flush(), 300),
      };
    }
  }

  private flush() {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    const block = this.pending.lines.join("\n");
    this.pending = null;
    this.record(block);
  }

  record(block: string, fixedTitle?: string) {
    const errLine = block.split("\n").find((l) => ERROR_RE.test(l)) ?? block.split("\n")[0];
    const frame = block.split("\n").find((l) => /^\s+at\s/.test(l)) ?? "";
    const id = signature(`${errLine}|${frame}`);
    const now = Date.now();
    let inc = this.incidents.get(id);
    if (!inc) {
      inc = { id, title: fixedTitle ?? errLine.trim().slice(0, 160), count: 0, firstSeen: now, lastSeen: now, sample: block, status: "open" };
      this.incidents.set(id, inc);
    }
    if (inc.status === "fixed" && inc.fixedAt && now - inc.fixedAt > 5_000) {
      inc.status = "open";
      inc.count = 0;
      inc.regressed = true;
    }
    inc.count++;
    inc.lastSeen = now;
    inc.sample = block;
    for (const fn of this.listeners) fn(inc);
  }

  recentLines(source: string, n: number): string[] {
    const out: string[] = [];
    for (let i = this.lines.length - 1; i >= 0 && out.length < n; i--) {
      if (this.lines[i].source === source) out.unshift(this.lines[i].text);
    }
    return out;
  }

  since(ts: number, limit = 500): LogLine[] {
    return this.lines.filter((l) => l.ts > ts).slice(-limit);
  }

  startHealthcheck(url: string, isRunning: () => boolean, everyMs = 10_000) {
    setInterval(async () => {
      if (!isRunning()) return;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
        this.healthFailures = 0;
      } catch (e) {
        if (++this.healthFailures >= 3) {
          this.healthFailures = 0;
          const recent = this.recentLines("app", 40).join("\n");
          this.record(`HealthcheckError: ${url} failing: ${(e as Error).message}\n--- recent log ---\n${recent}`, `Healthcheck failing: ${url}`);
        }
      }
    }, everyMs);
  }
}

/** Normalize volatile parts (numbers, ids, quoted values, line:col) so repeats group together. */
function signature(s: string): string {
  const norm = s
    .replace(/:\d+:\d+/g, "")
    .replace(/0x[0-9a-f]+/gi, "#")
    .replace(/["'`][^"'`]*["'`]/g, "''")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
  return Bun.hash(norm).toString(16);
}
