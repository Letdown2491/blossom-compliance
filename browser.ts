/**
 * Browser entry point for Blossom compliance tests
 *
 * Usage:
 * ```ts
 * import { runTests, setServerUrl } from "./browser.ts";
 *
 * setServerUrl("https://nostr.download");
 * const results = await runTests();
 * console.log(results);
 * ```
 */

export { setServerUrl, getServerUrl } from "./helpers/config.ts";
export type { ServerTarget } from "./helpers/config.ts";

export { BudTest, MUST, SHOULD, MAY, SKIP } from "./helpers/bud-spec.ts";
export type { AssertResult } from "./helpers/bud-spec.ts";

// Re-export helpers
export { sha256Hex, randomBytes } from "./helpers/crypto.ts";
export { apiRequest } from "./helpers/http.ts";
export type { ApiResponse } from "./helpers/http.ts";
export { generateTestImage } from "./helpers/test-blob.ts";
export type { TestBlob } from "./helpers/test-blob.ts";
export { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
export type { KeyPair } from "./helpers/nostr.ts";

// Import all test modules
import { run as runBud00 } from "./bud-00.test.ts";
import { run as runBud01 } from "./bud-01.test.ts";
import { run as runBud02 } from "./bud-02.test.ts";
import { run as runBud03 } from "./bud-03.test.ts";
import { run as runBud04 } from "./bud-04.test.ts";
import { run as runBud05 } from "./bud-05.test.ts";
import { run as runBud06 } from "./bud-06.test.ts";
import { run as runBud07 } from "./bud-07.test.ts";
import { run as runBud08 } from "./bud-08.test.ts";
import { run as runBud09 } from "./bud-09.test.ts";
import { run as runBud10 } from "./bud-10.test.ts";
import { run as runBud11 } from "./bud-11.test.ts";
import { run as runBud12 } from "./bud-12.test.ts";

import type { AssertResult } from "./helpers/bud-spec.ts";

interface BudResult {
  budId: string;
  mandatory: boolean;
  cases: AssertResult[];
}

interface TestResult {
  server: string;
  buds: BudResult[];
  duration: number;
}

const tests: { budId: string; mandatory: boolean; run: () => Promise<AssertResult[]> }[] = [
  { budId: "BUD-00", mandatory: true, run: runBud00 },
  { budId: "BUD-01", mandatory: true, run: runBud01 },
  { budId: "BUD-02", mandatory: false, run: runBud02 },
  { budId: "BUD-03", mandatory: false, run: runBud03 },
  { budId: "BUD-04", mandatory: false, run: runBud04 },
  { budId: "BUD-05", mandatory: false, run: runBud05 },
  { budId: "BUD-06", mandatory: false, run: runBud06 },
  { budId: "BUD-07", mandatory: false, run: runBud07 },
  { budId: "BUD-08", mandatory: false, run: runBud08 },
  { budId: "BUD-09", mandatory: false, run: runBud09 },
  { budId: "BUD-10", mandatory: false, run: runBud10 },
  { budId: "BUD-11", mandatory: false, run: runBud11 },
  { budId: "BUD-12", mandatory: false, run: runBud12 },
];

/**
 * Run all BUD compliance tests
 */
export async function runTests(): Promise<TestResult> {
  const server = getServerUrl();
  if (!server) {
    throw new Error("Server URL not set. Call setServerUrl() first.");
  }

  const start = Date.now();
  const buds: BudResult[] = [];

  for (const test of tests) {
    try {
      const cases = await test.run();
      buds.push({
        budId: test.budId,
        mandatory: test.mandatory,
        cases,
      });
    } catch (err) {
      buds.push({
        budId: test.budId,
        mandatory: test.mandatory,
        cases: [{
          name: test.budId,
          status: "fail",
          message: err instanceof Error ? err.message : String(err),
        }],
      });
    }
  }

  return {
    server,
    buds,
    duration: Date.now() - start,
  };
}

/**
 * Run a single BUD test
 */
export async function runBud(budId: string): Promise<BudResult | null> {
  const test = tests.find(t => t.budId === budId);
  if (!test) return null;

  const cases = await test.run();
  return {
    budId: test.budId,
    mandatory: test.mandatory,
    cases,
  };
}

/**
 * Get summary of test results
 */
export function getSummary(result: TestResult): {
  pass: number;
  warn: number;
  fail: number;
  skip: number;
} {
  let pass = 0, warn = 0, fail = 0, skip = 0;

  for (const bud of result.buds) {
    for (const c of bud.cases) {
      if (c.status === "pass") pass++;
      else if (c.status === "warn") warn++;
      else if (c.status === "fail") fail++;
      else if (c.status === "skip") skip++;
    }
  }

  return { pass, warn, fail, skip };
}
