# AGENTS.md

## Project

Blossom compliance test suite — validates Blossom server implementations against the [BUD specifications](https://github.com/hzrd149/blossom). Tests are HTTP calls against a live server, not unit tests.

## Runtime & Setup

- **Bun only** (not Node). Install via `curl -fsSL https://bun.sh/install | bash`.
- `bun install` — only three deps: `nostr-tools`, `@scure/base`, `@napi-rs/canvas` (native, used for generating test images).
- `blossom/` is a git submodule containing the actual BUD spec documents (`blossom/buds/00.md` through `blossom/buds/12.md`). Not executed — reference only when understanding what a test should validate.

## Running Tests

**Always set `BLOSSOM_SERVER_URL`** — tests hit a live server over HTTP.

```bash
# Full report (HTML + JSON, always exits 0)
BLOSSOM_SERVER_URL=https://your-server.com bun run report.ts

# Quick CLI run (exits non-zero on failure, use for CI)
BLOSSOM_SERVER_URL=https://your-server.com bun test

# Without BLOSSOM_SERVER_URL: runs against 11 hardcoded public servers
bun run report.ts
```

- `bun run report.ts` → writes `report/index.html` + `report/results.json` (gitignored, always exits 0).
- `bun test` → exits non-zero on failure. Note: Bun's test runner doesn't discover our custom `run()` exports, so `bun test` may show 0 tests. **Prefer `bun run report.ts`** and check the JSON output.
- To inspect results programmatically: `cat report/results.json | jq '.[].buds[].cases[] | select(.status=="fail")'`

## Test Architecture

Tests are **not** standard Bun test files. Each `bud-XX.test.ts` exports:

- `budId: string` — e.g. `"BUD-02"`
- `mandatory: boolean` — only BUD-00 and BUD-01 are mandatory
- `run(): Promise<AssertResult[]>` — the test function

`report.ts` dynamically imports each module and calls `run()`.

### Assertion framework

**`helpers/bud-spec.ts`** — spec-lexical DSL that mirrors BUD spec language. Uses RFC 2119 keywords as assertion functions with correct severity:

| Keyword | Mandatory BUD fail | Optional BUD fail | When to use |
|---------|-------------------|-------------------|-------------|
| `MUST(check)` | `fail` | `warn` | Hard requirement from spec |
| `MUST_NOT(check)` | `fail` | `warn` | Hard prohibition |
| `SHOULD(check)` | `warn` | `warn` | Recommendation |
| `SHOULD_NOT(check)` | `warn` | `warn` | Advisory prohibition |
| `MAY(check, { featureDetected })` | `warn`/`skip` | `warn`/`skip` | Optional feature |

Check combinators produce `CheckResult` objects fed into the keywords:

- **HTTP**: `STATUS(res, 200)`, `STATUS(res, [200, 201])`, `STATUS_SUCCESS(res)`, `STATUS_ERROR(res)`
- **Headers**: `HEADER(res, "name", "value")`, `HEADER(res, "name", HEADER_DEFINED)`, `HEADER(res, "name", HEADER_MISSING)`, `HEADER(res, "name", /^regex/)`, `HEADER_CONTAINS(res, "name", "substr")`
- **Values**: `EQUALS(a, b, name)`, `NOT_EQUALS`, `ONE_OF`, `DEFINED`, `TRUTHY`, `GREATER_THAN`, `LESS_THAN`, `MATCHES`, `CONTAINS`
- **Crypto**: `HASH_MATCHES(data, sha256, name)` (async)
- **Descriptors**: `DESCRIPTOR(res)`, `DESCRIPTOR_FIELDS(d)`, `DESCRIPTOR_HASH(d, expected)`
- **Requests**: `GET`, `HEAD`, `PUT`, `DELETE`, `OPTIONS`, `GET_WITH_AUTH`, `PUT_WITH_AUTH`, `DELETE_WITH_AUTH`
- **Structure**: `SECTION(name, fn)`, `AUTH_REQUIRED()`, `TRACK_UPLOAD()`, `CLEANUP()`

Example test using `BudTest` builder:

```ts
import { BudTest, MUST, SHOULD, MAY, GET, PUT, STATUS, HEADER, HEADER_DEFINED } from "./helpers/bud-spec.ts";

export const { budId, mandatory, run } = BudTest("BUD-04", false)
  .implemented({
    name: "PUT /mirror endpoint exists",
    check: async () => (await PUT("/mirror", { body: '{"url":"https://example.com/test"}' })).status !== 404,
  })
  .section("PUT /mirror", async ({ MUST, SHOULD, PUT, STATUS, DESCRIPTOR }) => {
    const res = await PUT("/mirror", { body: '{"url":"https://example.com/test"}' });
    MUST(STATUS(res, [200, 201]));
    SHOULD(DESCRIPTOR(res));
  })
  .build();
```

- `.implemented()` gates an optional BUD — if the check returns false, all sections are skipped instead of producing a wall of warnings. Mandatory BUDs always run regardless.
- `.section()` groups tests under a named heading; the section name prefixes all test names in results.
- Each section should do its own upload/setup for isolation.

### Auth Pattern

- Nostr kind:24242 events for Blossom auth (BUD-11).
- `apiRequestWithAuthRetry` tries unauthenticated first, retries with auth on 401.
- `helpers/nostr.ts`: `generateKeyPair`, `buildAuthEvent`, `authHeader` — auth uses base64url encoding by default; `authHeaderStandardBase64` exists for testing standard base64 acceptance.
- In bud-spec tests: use `PUT_WITH_AUTH`, `GET_WITH_AUTH`, `DELETE_WITH_AUTH` which wrap the retry logic. Check `uploadRes.authRequired` to build auth headers for subsequent requests, and call `AUTH_REQUIRED()` to mark the last result.

### Cleanup

Tests that upload blobs must track them for deletion. Call `TRACK_UPLOAD(sha256, keyPair)` after a successful upload.

## BUD Modules

| BUD | Mandatory | Notes |
|-----|-----------|-------|
| 00 | Yes | Server reachability |
| 01 | Yes | CORS, error responses, blob retrieval, HEAD, range requests |
| 02–09, 11–12 | No | Optional — failures become warnings in report mode |
| 03, 10 | No | Client-side only — skipped, no server endpoints |
