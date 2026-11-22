/**
 * Thin fetch-based clients for the Anthropic Messages API and any OpenAI-compatible
 * Chat Completions API (OpenAI, OpenRouter, Groq, Gemini's OpenAI endpoint, local vLLM...).
 * No SDKs, so the request/response mapping for tool use is visible in one place.
 */
import type { LLM, LLMResponse, Message, ToolCall, ToolDef } from "./types.js";

export class HttpError extends Error {
  constructor(readonly status: number, body: string) {
    super(`HTTP ${status}: ${body.slice(0, 300)}`);
  }
  /** 429 and 5xx are worth retrying; 4xx is a bug in the request. */
  get retryable() {
    return this.status === 429 || this.status >= 500;
  }
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, text);
  return JSON.parse(text);
}

export class AnthropicLLM implements LLM {
  readonly name: string;
  constructor(
    private apiKey: string,
    private model = "claude-sonnet-4-5",
    private timeoutMs = 60_000,
  ) {
    this.name = `anthropic:${model}`;
  }

  async complete(messages: Message[], tools: ToolDef[]): Promise<LLMResponse> {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const out: any[] = [];
    for (const m of messages) {
      if (m.role === "user") out.push({ role: "user", content: m.content });
      else if (m.role === "assistant") {
        const content: any[] = [];
        if (m.content) content.push({ type: "text", text: m.content });
        for (const c of m.toolCalls ?? []) content.push({ type: "tool_use", id: c.id, name: c.name, input: c.args });
        out.push({ role: "assistant", content });
      } else if (m.role === "tool") {
        const block = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content, is_error: !!m.isError };
        const last = out[out.length - 1];
        // consecutive tool results must share one user turn
        if (last?.role === "user" && Array.isArray(last.content) && last.content[0]?.type === "tool_result")
          last.content.push(block);
        else out.push({ role: "user", content: [block] });
      }
    }
    const data = await postJson(
      "https://api.anthropic.com/v1/messages",
      { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
      {
        model: this.model,
        max_tokens: 1024,
        system,
        messages: out,
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      },
      this.timeoutMs,
    );
    const text = data.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
    const toolCalls: ToolCall[] = data.content
      .filter((b: any) => b.type === "tool_use")
      .map((b: any) => ({ id: b.id, name: b.name, args: b.input ?? {} }));
    return { text, toolCalls, usage: { inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 } };
  }
}

export class OpenAICompatibleLLM implements LLM {
  readonly name: string;
  constructor(
    private apiKey: string,
    private model = "gpt-4o-mini",
    private baseUrl = "https://api.openai.com/v1",
    private timeoutMs = 60_000,
  ) {
    this.name = `openai-compatible:${model}`;
  }

  async complete(messages: Message[], tools: ToolDef[]): Promise<LLMResponse> {
    const out = messages.map((m) => {
      if (m.role === "assistant")
        return {
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls?.length
            ? m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }))
            : undefined,
        };
      if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      return { role: m.role, content: m.content };
    });
    const data = await postJson(
      `${this.baseUrl.replace(/\/$/, "")}/chat/completions`,
      { authorization: `Bearer ${this.apiKey}` },
      {
        model: this.model,
        temperature: 0,
        messages: out,
        tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      },
      this.timeoutMs,
    );
    const msg = data.choices[0].message;
    const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((c: any) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(c.function.arguments || "{}");
      } catch {
        args = { __unparseable: c.function.arguments };
      }
      return { id: c.id, name: c.function.name, args };
    });
    return {
      text: msg.content ?? "",
      toolCalls,
      usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
    };
  }
}

/** Pick a provider from environment variables. */
export function llmFromEnv(): LLM {
  if (process.env.ANTHROPIC_API_KEY) return new AnthropicLLM(process.env.ANTHROPIC_API_KEY, process.env.LLM_MODEL);
  if (process.env.OPENAI_API_KEY)
    return new OpenAICompatibleLLM(process.env.OPENAI_API_KEY, process.env.LLM_MODEL, process.env.OPENAI_BASE_URL);
  throw new Error("Set ANTHROPIC_API_KEY, or OPENAI_API_KEY (+ OPENAI_BASE_URL for other OpenAI-compatible APIs)");
}
