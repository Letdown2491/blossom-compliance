import {
  BudTest,
  MUST,
  GET,
  LESS_THAN,
} from "./helpers/bud-spec.ts";

export const budId = "BUD-00";
export const mandatory = true;
export const description = "Server Reachability";

export const { run } = BudTest("BUD-00", true)
  .section("Server reachability", async ({ baseUrl, MUST, GET, LESS_THAN }) => {
    const res = await GET("/", { baseUrl });
    MUST(LESS_THAN(res.status, 500, "server is reachable and responds to HTTP requests"));
  })
  .build();
