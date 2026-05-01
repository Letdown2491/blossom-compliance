/**
 * Browser entry point for Blossom compliance tests.
 * Built with `bun build --target=browser` and embedded in compliance.html.
 */

import { resetResults, getResults, IS_BROWSER } from "./helpers/bud-spec.ts";
import { cleanupAll } from "./helpers/cleanup.ts";
import type { AssertResult } from "./helpers/assert.ts";

import { run as runBud00 } from "./bud-00.test.ts";
import { run as runBud01 } from "./bud-01.test.ts";
import { run as runBud02 } from "./bud-02.test.ts";
import { run as runBud04 } from "./bud-04.test.ts";
import { run as runBud05 } from "./bud-05.test.ts";
import { run as runBud06 } from "./bud-06.test.ts";
import { run as runBud07 } from "./bud-07.test.ts";
import { run as runBud08 } from "./bud-08.test.ts";
import { run as runBud09 } from "./bud-09.test.ts";
import { run as runBud11 } from "./bud-11.test.ts";
import { run as runBud12 } from "./bud-12.test.ts";

interface BudResult {
  budId: string;
  mandatory: boolean;
  description: string;
  cases: AssertResult[];
}

const BUD_TESTS: { budId: string; mandatory: boolean; description: string; run: (baseUrl: string) => Promise<AssertResult[]> }[] = [
  { budId: "BUD-00", mandatory: true, description: "Server Reachability", run: runBud00 },
  { budId: "BUD-01", mandatory: true, description: "Blossom Server Basics", run: runBud01 },
  { budId: "BUD-02", mandatory: false, description: "Blob Upload", run: runBud02 },
  { budId: "BUD-04", mandatory: false, description: "Blob Mirror", run: runBud04 },
  { budId: "BUD-05", mandatory: false, description: "Media Optimization", run: runBud05 },
  { budId: "BUD-06", mandatory: false, description: "Upload Requirements", run: runBud06 },
  { budId: "BUD-07", mandatory: false, description: "Paid Upload and Download", run: runBud07 },
  { budId: "BUD-08", mandatory: false, description: "Nostr File Metadata Tags", run: runBud08 },
  { budId: "BUD-09", mandatory: false, description: "Blob Report", run: runBud09 },
  { budId: "BUD-11", mandatory: false, description: "Nostr Authorization", run: runBud11 },
  { budId: "BUD-12", mandatory: false, description: "Blob Management", run: runBud12 },
];

export async function runAll(serverUrl: string): Promise<BudResult[]> {
  const buds: BudResult[] = [];

  for (const test of BUD_TESTS) {
    resetResults();
    try {
      let cases = await test.run(serverUrl);
      // Downgrade fail → warn for non-mandatory BUDs
      if (!test.mandatory) {
        cases = cases.map(c => c.status === "fail" ? { ...c, status: "warn" as const } : c);
      }
      buds.push({ budId: test.budId, mandatory: test.mandatory, description: test.description, cases });
    } catch (err) {
      buds.push({
        budId: test.budId,
        mandatory: test.mandatory,
        description: test.description,
        cases: [{ name: `${test.budId} runner error`, status: test.mandatory ? "fail" : "warn", message: err instanceof Error ? err.message : String(err) }],
      });
    }
  }

  // Cleanup tracked uploads
  try { await cleanupAll(serverUrl); } catch {}

  return buds;
}

export { BUD_TESTS };
