# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `BLOSSOM_TEST_SK` environment variable pins the suite's signing identity to a given
  hex secret key, so members-only and whitelist-gated servers can be tested. When unset,
  a random key is generated per keypair as before.
  Thanks [@Letdown2491](https://github.com/Letdown2491) ([#1]).

### Fixed

- `BLOSSOM_TEST_SK` is now validated as 64 hex characters up front. An invalid value
  previously threw from deep inside `nostr-tools` with a stack trace that never
  mentioned the environment variable.

[#1]: https://github.com/v0l/blossom-compliance/pull/1

## [1.3.0] - 2026-07-30

A spec-accuracy audit of the whole suite against the BUD documents. Several tests
asserted requirements the specs do not make, and several others could never fail —
so servers were being both wrongly failed and wrongly passed.

Validated against a local [route96](https://github.com/v0l/route96) instance:
**26 pass / 48 warn / 6 fail → 199 pass / 0 warn / 1 fail**, where the single
remaining failure is a genuine spec violation in that server.

### Fixed — tests that could never fail (false passes)

- **HEAD response body checks were tautologies.** `bud-01`, `bud-05` and `bud-06`
  asserted `body.length === 0` for HEAD responses, but per the Fetch standard a HEAD
  response body is always discarded by the platform — a server returning a body was
  never observable. These now record an explicit `SKIP` instead of a fake pass.
- **BUD-01 redirect test was dead code.** The 307/308 branch was unreachable because
  requests used the default `redirect: "follow"`, so the "redirect URL MUST contain the
  same sha256" requirement was never verified. Now uses `redirect: "manual"`.
- **BUD-00 passed for unreachable servers.** `LESS_THAN(status, 500)` succeeded on a
  network error, which yields `status: 0`. Added a `REACHABLE()` combinator that treats
  a transport failure as a hard failure rather than a skip.
- **BUD-01 Content-Type default test never tested the default.** It uploaded *with* an
  explicit `application/octet-stream` header and then only checked that some
  Content-Type existed. It now uploads with no Content-Type and asserts the value.
- **BUD-11 server-tag scoping test was self-confirming.** It branched on the response
  status and then re-asserted that same status inside each branch, so a server wrongly
  rejecting a valid token was recorded as a pass.
- **BUD-02 "new blob returns 201" accepted 200.** Test blobs embed a random UID, so the
  blob is guaranteed new and the spec MUST is genuinely testable. Now asserts 201.
- **BUD-07 missing `X-Reason` passed.** The spec requires a 400 on failed payment proof
  to *include* `X-Reason`; the test only checked non-emptiness when it happened to be
  present. Presence is now asserted.
- **Missing `accept-ranges` never warned** in BUD-01 — the SHOULD was only issued when
  the header was already present, i.e. exactly when it could not fail.

### Fixed — requirements the specs do not make (false failures)

- **`server` auth tag was a full URL.** BUD-11 requires "a lowercase domain name only
  (e.g. `cdn.example.com`), **not a full URL**". Every token the suite generated
  violated this, so strictly-compliant servers rejected all authenticated requests.
- **Auth retry only fired on exactly 401.** Real servers also answer `400 "missing auth
  event"` or 403 for missing authorization, so upload-dependent sections aborted en
  masse. `apiRequestWithAuthRetry` now retries on 400/401/403 and only reports
  `authRequired` when the retry actually succeeds.
- **MUSTs sourced from SHOULD tables.** BUD-01/04/06/12 status-code tables are prefixed
  "Servers **SHOULD** use the following status codes"; assertions against them were
  `MUST`. Downgraded to `SHOULD` (affects BUD-01, which is mandatory).
- **`X-SHA-256` mismatch was asserted as MUST 409** in BUD-02 and BUD-05. The spec says
  a server *MAY* use the value to enforce rejection policies.
- **BUD-09 status whitelist was too narrow.** The spec allows "a success code or a code
  in the 4xx/5xx range"; the hardcoded list omitted 202/402/404/413/429/503. Also
  removed the invented requirement to reject reports for unknown hashes.
- **BUD-09 sent an invalid Authorization header.** BUD-09 defines none — the signed
  kind:1984 event *is* the authorization — and `report` is not a valid BUD-11 `t` verb,
  so strict servers 401'd and silently skipped the real checks.
- **BUD-11 required auth that the spec makes optional.** Authorization is a MAY; open
  servers failed every "MUST reject" assertion. These are now gated on whether the
  server actually enforces auth on `PUT /upload`.
- **BUD-11 required endpoints owned by other optional BUDs** (`/list`, `/mirror`,
  `/media`) and BUD-08 required `/mirror`. These now skip when absent.
- **BUD-11 "SHOULD accept standard base64" was invented** — the spec mandates base64url
  only, and rejecting standard base64 is arguably more compliant. Now informational.
- **BUD-04 accepted 202 for `/mirror`**, which appears nowhere in that spec's status
  table, and required 502 for unreachable URLs where a 400 is equally valid.
- **BUD-06 required 400 for a missing `X-SHA-256`**, a status the spec never defines,
  and required 413 for large uploads where a server with no size limit may return 200.
- **BUD-07 asserted BUD-02 upload requirements** on servers that don't charge, failing
  them three times for unrelated policy rejections.
- **BUD-08 asserted nip94 `url`/`m` equality with the descriptor**, which is inferred
  from the spec's example only, and treated the nip94 array shape as MUST where the
  spec says "should".
- **BUD-12 required 400/404/401** from SHOULD-level tables, and rejected a 400 for a
  wrong `x` tag that BUD-11's own tests accept.

### Fixed — framework

- `HEADER`, `HEADER_CONTAINS` and `DESCRIPTOR` had no fetch-error guard. On a network
  or CORS failure, `HEADER(..., HEADER_MISSING)` returned a **false pass**, and the
  others reported failures instead of skips.
- `MAY` ignored `fetchSkipped`, recording network errors as warns instead of skips.
- Unhandled section exceptions always recorded `fail`, ignoring the optional-BUD
  downgrade. Masked in `report.ts` but not for other consumers such as `browser-entry.ts`.
- Auth events used `created_at: now`; BUD-11 requires it to be in the past, so a 1s
  clock skew could cause intermittent rejections. Now backdated by 1s.

### Fixed — coverage gaps and hygiene

- **BUD-12 skipped all DELETE tests when `/list` was absent.** `/list` is "optional and
  unrecommended" but "Servers MUST accept DELETE requests" — the gate now accepts either.
- **"Not implemented" is now consistent**: `NOT_IMPLEMENTED_STATUS` covers 404, 405 and
  501. Previously a 405 was treated as "implemented", producing spurious failures.
- BUD-01 CORS preflight now sends a real `Origin` / `Access-Control-Request-Method`, so
  servers that only emit CORS headers for genuine preflights aren't wrongly failed, and
  it now checks for the `*` the spec requires alongside `Authorization`.
- BUD-01 now compares HEAD `Content-Length` against both GET and the known blob size,
  and asserts the Content-Type *value* (a MUST) rather than mere presence.
- Blobs uploaded during negative tests in BUD-02/05/07/11 are now tracked for cleanup
  instead of leaking on servers that accept them.

### Changed

- `blossom` spec submodule updated to `b5bd280`, which clarifies that a BUD may define
  client-side conventions servers need not implement — confirming the existing decision
  to skip BUD-03 and BUD-10.

### Added

- `REACHABLE(res, name)` — transport-level reachability check where a fetch error is a
  hard failure rather than a skip.
- `NOT_IMPLEMENTED_STATUS` — shared 404/405/501 constant for optional-BUD gating.
- `serverDomain(url)` in `helpers/nostr.ts` — normalises a URL to the bare lowercase
  domain required by BUD-11.
- `redirect` option on `apiRequest` / `RequestOptions` for observing 3xx responses.
