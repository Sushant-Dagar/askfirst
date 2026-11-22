/**
 * Deterministic stand-in model for tests and offline evals. Each turn is a function of the
 * conversation so far, so a script can react to tool results and errors like a real model.
 */
import type { LLM, LLMResponse, Message, ToolCall, ToolDef } from "./types.js";

export type ScriptStep = (messages: Message[], tools: ToolDef[]) => LLMResponse | Error;

let counter = 0;
export const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: `call_${++counter}`,
  name,
  args,
});
export const say = (text: string, ...toolCalls: ToolCall[]): LLMResponse => ({ text, toolCalls });

/** Last tool result in the conversation. */
export function lastTool(messages: Message[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "tool") return m;
  }
  return undefined;
}

export class ScriptedLLM implements LLM {
  readonly name = "scripted";
  calls = 0;
  private i = 0;
  constructor(private steps: ScriptStep[]) {}

  async complete(messages: Message[], tools: ToolDef[]): Promise<LLMResponse> {
    this.calls++;
    const step = this.steps[Math.min(this.i, this.steps.length - 1)];
    const r = step(messages, tools);
    if (r instanceof Error) throw r; // a failed request does not consume the step, like a real retry
    this.i++;
    return r;
  }
}
