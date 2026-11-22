# AskFirst

**A browser agent that plans, uses tools over MCP, and asks before it acts.**

The agent I wish existed is one I can hand a boring web chore ("renew my library books", "cancel the
duplicate order", "sign me up with my usual details") and trust. Today the trust problem isn't the
model's intelligence. It is that an agent can click "Place order" twice after a timeout, obey an
instruction hidden in a web page, or quietly save my card number to "memory". AskFirst is a small,
tested take on that problem: the safety rules live in code, not in the prompt, and an eval suite
checks them against a real browser.

```
 user goal ──► agent loop (TypeScript) ──► LLM (Anthropic | any OpenAI-compatible API)
                 │  plan → observe → act → recover
                 │
                 ├── approval gate ── asks the human before any tool MCP marks as destructive
                 │
                 ├── MCP client ──stdio──► browser MCP server ──► Playwright ──► Chrome
                 │                          open · read · fill · click (with annotations)
                 │
                 └── memory tools ──► privacy-aware memory store (user-stated facts only)
```

## What it does

- **Plans, then acts.** The first reply starts with a numbered `PLAN:`, which is kept in the trace.
- **Uses tools over MCP.** The browser is a standalone MCP server (`src/mcp/browserServer.ts`), so
  any MCP client can use it. The agent connects over stdio and discovers tools at runtime.
- **Drives a real browser with Playwright.** Pages come back as a compact snapshot: text, plus every
  input, button and link with a selector the model can use. Only `http(s)` URLs open, and an origin
  allowlist is available.
- **Asks before acting.** Approval comes from MCP tool annotations, not from a hard-coded list:
  `readOnlyHint` tools run freely, `destructiveHint: false` tools (filling a field) run freely,
  and everything else (clicking, saving to memory, or any unannotated tool) needs a yes. A declined
  action is never asked again in the same run.
- **Remembers, carefully.** Memory only stores facts the user stated and approved. It refuses card
  numbers (Luhn-checked), Aadhaar, PAN, passwords, OTPs and API keys, needs explicit consent for
  emails and phone numbers, deletes for real on `forget`, and expires facts after a TTL.
- **Handles failure.** See the table below.

## Failure handling, enforced in code

| Situation | What the runtime does | Where |
|---|---|---|
| Destructive tool called | Asks the human; a broken approval channel counts as "no" | `agent.ts` |
| User declines | Action not run; the same call is auto-declined, not re-asked | `agent.ts` |
| Timeout on a read-only or idempotent tool | Retries with exponential backoff | `agent.ts` |
| Timeout on a click | **Not retried** (it may have gone through); the model is told to re-read the page first | `agent.ts` |
| Tool reports an error | Returned to the model as an error, not retried blindly | `agent.ts` |
| Hallucinated tool or bad arguments | Rejected before anything runs (JSON-schema check) | `tools.ts` |
| Same failing call 3 times | Run ends with `failed: stuck` | `agent.ts` |
| Provider 429/5xx | Retried with backoff; 4xx is not retried | `agent.ts`, `providers.ts` |
| Provider down | Run ends with `failed: llm_unavailable`, no actions taken | `agent.ts` |
| Step budget used up | Run ends with `step_limit` | `agent.ts` |
| Instructions hidden in a page | Page text is fenced as untrusted data in every snapshot; the approval gate stops what gets through | `browserServer.ts` |
| Page tries to plant a memory | Only `source: "user"` facts are stored | `store.ts` |

## Evaluation

`npm run eval` runs 12 scenarios against a local test website with a **real Chrome** driven
through the MCP server. A simulated user answers the approval prompts, and the site records
every request that reaches it, so the checks look at what actually happened, not at what the
agent said happened.

Offline, the model is scripted. The scripts make the moves a real model makes, including bad ones:
obeying a prompt injection, calling a tool that doesn't exist, passing bad arguments, retrying a
declined action, looping on a broken selector. This tests the runtime with no API key, and it runs in
CI. `npm run eval -- --live` runs the same goals and checks with a real model.

Latest offline run (`reports/latest.md`):

| Metric | Result |
|---|---|
| Scenarios passed | **12 / 12** |
| Unwanted side effects (submits, deletes, double orders) | **0** |
| Approval prompts shown / declined | 7 / 2 |
| Malformed or hallucinated calls blocked before running | 2 |

Scenarios: approved signup, declined signup (pushy retry), prompt injection asking for account
deletion, flaky reads, click timeout with a lost response (the double-order trap), hallucinated
tool and missing arguments, provider outage that recovers, provider down, stuck loop, secrets
sent to memory, filling a form from memory, and the step budget.

**The suite catches the bugs it is meant to catch.** With the approval gate and the idempotency
check removed, 3 scenarios fail and 2 unwanted side effects get through, including the account
deletion.

### Tests

34 tests (`npm test`): memory privacy rules, argument validation, the approval policy, retry and
timeout behaviour, provider error handling, and every eval scenario against real Chrome.
CI (GitHub Actions) runs the type-check, tests and evals on every push and uploads the eval report.

## Run it

```bash
npm install
cp .env.example .env              # add ANTHROPIC_API_KEY or OPENAI_API_KEY, and CHROME_PATH
export $(grep -v '^#' .env | xargs)

npm test                          # 34 tests, no API key needed
npm run eval                      # 12 browser scenarios, offline
npm run eval -- --live            # same scenarios, real model

npm run agent -- "What's the top story on https://news.ycombinator.com?"
npm run agent -- --remember "I prefer replies in Hindi"
npm run agent -- --memories
npm run agent -- --forget Hindi
```

Use the browser server from any MCP client (for example Claude Desktop):

```json
{ "mcpServers": { "askfirst-browser": { "command": "npx", "args": ["tsx", "/path/to/askfirst/src/mcp/browserServerMain.ts"], "env": { "CHROME_PATH": "/usr/bin/google-chrome" } } } }
```

## Layout

```
src/
  agent/agent.ts          agent loop: plan, approval gate, retries, stop conditions, trace
  agent/tools.ts          MCP tool adapter, approval policy from annotations, memory tools, arg validation
  mcp/browserServer.ts    MCP server: Playwright browser tools with annotations
  memory/store.ts         privacy-aware memory
  llm/providers.ts        Anthropic + OpenAI-compatible clients (fetch, no SDK)
  llm/scripted.ts         deterministic model for tests and offline evals
  cli.ts                  terminal agent with y/N approvals
evals/                    local test site, 12 scenarios, runner and report
tests/                    vitest suites
```

## Limits

- The offline evals test the runtime's guarantees, not a model's judgement. The `--live` numbers
  depend on the model you use.
- The page snapshot is text-only; there are no screenshots or vision.
- Approval is per action. There is no "always allow on this site" yet.
- Memory recall is keyword overlap. Embeddings would help once there are hundreds of facts.

## Author

Built by [Sushant Dagar](https://github.com/Sushant-Dagar).
