/**
 * LLM gateway. Two backends:
 *  - anthropic: official SDK (Claude). Credentials from ANTHROPIC_API_KEY.
 *  - openai:    any OpenAI-compatible /chat/completions endpoint (GPT, vLLM, Ollama, LiteLLM).
 */
import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config";

export interface ChatRequest {
  system: string;
  user: string;
  maxTokens?: number;
}

let anthropic: Anthropic | null = null;

export function complete(req: ChatRequest): Promise<string> {
  if (!config.llm.model) throw new Error("LLM_MODEL is not set");
  return config.llm.provider === "anthropic" ? completeAnthropic(req) : completeOpenAI(req);
}

async function completeAnthropic({ system, user, maxTokens }: ChatRequest): Promise<string> {
  anthropic ??= new Anthropic();
  // Streaming avoids HTTP timeouts on long code generations; finalMessage() collects the result.
  const stream = anthropic.beta.messages.stream({
    model: config.llm.model,
    max_tokens: maxTokens ?? 64000,
    // Server-side fallback: if the model declines (e.g. a false-positive safety refusal),
    // the API retries on a suitable model instead of failing the job.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort: config.llm.effort },
    system,
    messages: [{ role: "user", content: user }],
  } as any);
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") {
    throw new Error(`LLM declined the request (${(msg as any).stop_details?.category ?? "unknown"})`);
  }
  if (msg.stop_reason === "max_tokens") throw new Error("LLM output was truncated (max_tokens)");
  let text = "";
  for (const block of msg.content) if (block.type === "text") text += block.text;
  return text;
}

async function completeOpenAI({ system, user, maxTokens }: ChatRequest): Promise<string> {
  const res = await fetch(`${config.llm.baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(config.llm.apiKey ? { authorization: `Bearer ${config.llm.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: config.llm.model,
      max_tokens: maxTokens ?? 16000,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
    signal: AbortSignal.timeout(15 * 60_000),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
  const data = (await res.json()) as any;
  const choice = data.choices?.[0];
  if (choice?.finish_reason === "length") throw new Error("LLM output was truncated (length)");
  return choice?.message?.content ?? "";
}
