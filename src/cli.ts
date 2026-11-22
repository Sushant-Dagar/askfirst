/**
 * Usage:
 *   ANTHROPIC_API_KEY=... npm run agent -- "Sign me up for the newsletter on http://localhost:4173/signup.html"
 *   npm run agent -- --remember "My name is Asha Rao"     (stores a fact, asks first)
 *   npm run agent -- --forget "Asha"                      (deletes matching facts)
 *   npm run agent -- --memories                           (lists what is stored)
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { runAgent, type ApprovalRequest } from "./agent/agent.js";
import { mcpTools, memoryTools } from "./agent/tools.js";
import { llmFromEnv } from "./llm/providers.js";
import { MemoryStore } from "./memory/store.js";

const memory = new MemoryStore(process.env.ASKFIRST_MEMORY ?? ".askfirst/memory.json");
const rl = createInterface({ input: process.stdin, output: process.stdout });
const args = process.argv.slice(2);

async function confirm(q: string) {
  return /^y(es)?$/i.test((await rl.question(`${q} [y/N] `)).trim());
}

if (args[0] === "--memories") {
  for (const f of memory.all()) console.log(`${f.id}  ${f.text}`);
  process.exit(0);
}
if (args[0] === "--forget") {
  console.log(`Removed ${memory.forget(args.slice(1).join(" "))} fact(s).`);
  process.exit(0);
}
if (args[0] === "--remember") {
  const fact = args.slice(1).join(" ");
  const contact = /@|\d{10}/.test(fact) && (await confirm("This contains contact details. Store them?"));
  const r = memory.remember(fact, { source: "user", allowContact: contact });
  console.log(r.ok ? `Remembered (${r.fact.id}).` : `Not stored: ${r.reason}`);
  process.exit(0);
}

const goal = args.join(" ");
if (!goal) {
  console.error('Give the agent a task, e.g. npm run agent -- "Read http://example.com and summarise it"');
  process.exit(1);
}

let llm;
try {
  llm = llmFromEnv();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

const serverEntry = fileURLToPath(new URL("./mcp/browserServerMain.ts", import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["--import", "tsx", serverEntry],
  env: { ...process.env } as Record<string, string>,
});
const client = new Client({ name: "askfirst-cli", version: "0.1.0" });
await client.connect(transport);

const approve = async (req: ApprovalRequest) => {
  console.log("\n--- Approval needed ---");
  if (req.reason) console.log(`Agent: ${req.reason}`);
  console.log(`Action: ${req.tool} ${JSON.stringify(req.args)}`);
  return confirm("Allow this?");
};

const recalled = memory.recall(goal).map((f) => `- ${f.text}`).join("\n");
const result = await runAgent(goal, {
  llm,
  tools: [...(await mcpTools(client)), ...memoryTools(memory)],
  approve,
  context: recalled || undefined,
});

const plan = result.trace.find((e) => e.type === "plan");
if (plan && plan.type === "plan") console.log(`\n${plan.text}`);
console.log(`\n[${result.status}${result.reason ? `: ${result.reason}` : ""}] ${result.answer}`);
const tokens = result.trace.reduce((n, e) => (e.type === "llm" ? n + e.inputTokens + e.outputTokens : n), 0);
console.log(`steps=${result.steps} tokens=${tokens} actions=${result.executedActions.length}`);

await client.close();
rl.close();
