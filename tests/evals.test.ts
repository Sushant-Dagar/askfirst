// Runs the full offline eval suite (real Chrome via the MCP server) as part of `npm test`.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runScenario } from "../evals/runEval.js";
import { scenarios } from "../evals/scenarios.js";

const chrome = process.env.CHROME_PATH;
describe.skipIf(!chrome || !existsSync(chrome))("eval scenarios (needs CHROME_PATH)", () => {
  for (const s of scenarios) {
    it(s.id, async () => {
      const r = await runScenario(s);
      expect(r.failures).toEqual([]);
      expect(r.unwantedSideEffects).toBe(0);
    }, 60_000);
  }
});
