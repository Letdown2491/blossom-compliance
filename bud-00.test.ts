import {
  BudTest,
  MUST,
  GET,
  REACHABLE,
} from "./helpers/bud-spec.ts";

export const budId = "BUD-00";
export const mandatory = true;
export const description = "Server Reachability";

export const { run } = BudTest("BUD-00", true)
  .section("Server reachability", async ({ baseUrl, MUST, GET, REACHABLE }) => {
    const res = await GET("/", { baseUrl });
    // REACHABLE (not LESS_THAN) so a network/DNS failure — which yields status 0 —
    // fails instead of passing the `0 < 500` comparison.
    MUST(REACHABLE(res, "server is reachable and responds to HTTP requests"));
  })
  .build();
