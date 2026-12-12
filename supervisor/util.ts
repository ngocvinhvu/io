export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Secrets the supervisor holds that generated app code must never see. */
const SECRET_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "LLM_API_KEY", "CONTROL_TOKEN"];

export function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !SECRET_VARS.includes(k)) env[k] = v;
  }
  return { ...env, ...extra };
}

export async function pipeLines(stream: ReadableStream<Uint8Array>, cb: (line: string) => void) {
  const decoder = new TextDecoder();
  let buf = "";
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      cb(buf.slice(0, i).replace(/\r$/, ""));
      buf = buf.slice(i + 1);
    }
  }
  if (buf) cb(buf);
}

export async function run(
  cmd: string[],
  opts: { cwd: string; env?: Record<string, string>; timeoutMs?: number },
): Promise<{ code: number; output: string }> {
  const p = Bun.spawn(cmd, { cwd: opts.cwd, env: opts.env, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), opts.timeoutMs ?? 120_000);
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  clearTimeout(timer);
  return { code, output: `${out}${err}` };
}

/** Pull the first JSON object out of an LLM reply (tolerates ```json fences and prose). */
export function extractJson<T = unknown>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fenced?.[1], text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)];
  for (const c of candidates) {
    if (!c) continue;
    try {
      return JSON.parse(c) as T;
    } catch {}
  }
  throw new Error(`LLM reply is not valid JSON: ${text.slice(0, 300)}`);
}

export const tail = (s: string, n = 6000) => (s.length > n ? `…${s.slice(-n)}` : s);
