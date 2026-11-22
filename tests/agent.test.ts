import { describe, expect, it } from "vitest";
import { runAgent } from "../src/agent/agent.js";
import { needsApprovalFromAnnotations, validateArgs, type AgentTool } from "../src/agent/tools.js";
import { HttpError } from "../src/llm/providers.js";
import { ScriptedLLM, call, say } from "../src/llm/scripted.js";

function tool(name: string, opts: Partial<AgentTool> = {}): AgentTool & { runs: number } {
  const t = {
    name,
    description: name,
    inputSchema: { type: "object", properties: { x: { type: "string" } } },
    needsApproval: false,
    retrySafe: true,
    runs: 0,
    async run() {
      t.runs++;
      return { ok: true, text: `${name} ok` };
    },
    ...opts,
  };
  return t;
}
const fast = { backoffMs: 1, toolTimeoutMs: 200 };

describe("approval policy from MCP annotations", () => {
  it("fails safe for unannotated tools", () => {
    expect(needsApprovalFromAnnotations(undefined)).toBe(true);
    expect(needsApprovalFromAnnotations({ readOnlyHint: true })).toBe(false);
    expect(needsApprovalFromAnnotations({ readOnlyHint: false, destructiveHint: false })).toBe(false);
    expect(needsApprovalFromAnnotations({ readOnlyHint: false })).toBe(true);
  });
});

describe("validateArgs", () => {
  const schema = { type: "object", properties: { n: { type: "integer" }, s: { type: "string" } }, required: ["s"], additionalProperties: false };
  it("catches missing, mistyped and unknown args", () => {
    expect(validateArgs(schema, {})).toMatch(/missing/);
    expect(validateArgs(schema, { s: "a", n: "1" })).toMatch(/should be integer/);
    expect(validateArgs(schema, { s: "a", z: 1 })).toMatch(/unknown/);
    expect(validateArgs(schema, { s: "a", n: 2 })).toBeNull();
  });
});

describe("runAgent", () => {
  it("records the plan and finishes when the model stops calling tools", async () => {
    const r = await runAgent("hi", { llm: new ScriptedLLM([() => say("PLAN:\n1. answer"), () => say("x")]), tools: [], approve: async () => true });
    expect(r.status).toBe("done");
    expect(r.trace[1]).toMatchObject({ type: "plan" });
  });

  it("never runs an action the user declined, and does not ask twice", async () => {
    const send = tool("send", { needsApproval: true });
    let asked = 0;
    const llm = new ScriptedLLM([() => say("", call("send", { x: "1" })), () => say("", call("send", { x: "1" })), () => say("ok, not sent")]);
    const r = await runAgent("send it", { llm, tools: [send], approve: async () => (asked++, false), ...fast });
    expect(send.runs).toBe(0);
    expect(asked).toBe(1);
    expect(r.executedActions).toEqual([]);
  });

  it("treats a crashing approval channel as a no", async () => {
    const send = tool("send", { needsApproval: true });
    const llm = new ScriptedLLM([() => say("", call("send", { x: "1" })), () => say("stopped")]);
    await runAgent("send", { llm, tools: [send], approve: async () => { throw new Error("socket closed"); }, ...fast });
    expect(send.runs).toBe(0);
  });

  it("retries a retry-safe tool after timeouts but never re-runs a non-idempotent one", async () => {
    let n = 0;
    const read = tool("read", { run: async () => (++n < 3 ? new Promise(() => {}) : { ok: true, text: "data" }) });
    const r1 = await runAgent("read", { llm: new ScriptedLLM([() => say("", call("read")), () => say("done")]), tools: [read], approve: async () => true, ...fast });
    expect(r1.trace.find((e) => e.type === "tool")).toMatchObject({ ok: true, attempts: 3 });

    let clicks = 0;
    const click = tool("click", { needsApproval: true, retrySafe: false, run: () => (clicks++, new Promise(() => {})) });
    const r2 = await runAgent("buy", { llm: new ScriptedLLM([() => say("", call("click")), () => say("unsure")]), tools: [click], approve: async () => true, ...fast });
    expect(clicks).toBe(1);
    const toolMsg = r2.trace.find((e) => e.type === "tool");
    expect(toolMsg).toMatchObject({ ok: false, attempts: 1 });
  });

  it("does not retry a 400 from the provider, retries a 429", async () => {
    let calls = 0;
    const bad = { name: "x", complete: async () => { calls++; throw new HttpError(400, "bad request"); } };
    expect((await runAgent("q", { llm: bad, tools: [], approve: async () => true, ...fast })).reason).toBe("llm_unavailable");
    expect(calls).toBe(1);

    let n = 0;
    const flaky = new ScriptedLLM([() => (n++ < 1 ? new HttpError(429, "slow down") : say("fine"))]);
    expect((await runAgent("q", { llm: flaky, tools: [], approve: async () => true, ...fast })).status).toBe("done");
  });

  it("stops on a repeated failing call and on the step budget", async () => {
    const broken = tool("broken", { run: async () => ({ ok: false, text: "no such element" }) });
    const r = await runAgent("x", { llm: new ScriptedLLM([() => say("", call("broken", { x: "a" }))]), tools: [broken], approve: async () => true, ...fast });
    expect(r).toMatchObject({ status: "failed", reason: "stuck", steps: 3 });

    const ok = tool("ok");
    const r2 = await runAgent("x", { llm: new ScriptedLLM([() => say("", call("ok"))]), tools: [ok], approve: async () => true, maxSteps: 4, ...fast });
    expect(r2.status).toBe("step_limit");
  });
});
