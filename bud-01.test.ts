import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { sha256Hex } from "./helpers/crypto.ts";
import {
  BudTest,
  MUST,
  MUST_NOT,
  SHOULD,
  MAY,
  IS_BROWSER,
  SKIP,
  GET,
  HEAD,
  PUT,
  PUT_WITH_AUTH,
  OPTIONS,
  STATUS,
  HEADER,
  HEADER_CONTAINS,
  HEADER_DEFINED,
  STATUS_ERROR,
  EQUALS,
  DEFINED,
  GREATER_THAN,
  CONTAINS,
  ONE_OF,
  HASH_MATCHES,
  TRACK_UPLOAD,
  CLEANUP,
  AUTH_REQUIRED,
  UPLOAD_SUCCESS,
  isUploadSuccess,
} from "./helpers/bud-spec.ts";

export const budId = "BUD-01";
export const mandatory = true;
export const description = "Blossom Server Basics";

export const { run } = BudTest("BUD-01", true)

  // ── Cross origin headers ──────────────────────────────────────────
  // Spec: "Servers MUST set Access-Control-Allow-Origin: * on all responses"
  // Spec: "OPTIONS MUST set Access-Control-Allow-Headers: Authorization, *"
  // Spec: "OPTIONS MUST set Access-Control-Allow-Methods: GET, HEAD, PUT, DELETE"
  // Spec: "Access-Control-Max-Age: 86400 MAY be set"
  .section("Cross origin headers", async ({ baseUrl, MUST, MAY, GET, OPTIONS, HEADER, HEADER_CONTAINS, HEADER_DEFINED }) => {
    const res = await GET("/", { baseUrl });
    MUST(HEADER(res, "access-control-allow-origin", "*"));

    // Send a genuine preflight: servers that emit CORS headers only for real
    // preflights would otherwise falsely fail every assertion in this block.
    const optRes = await OPTIONS("/", {
      baseUrl,
      headers: {
        Origin: "https://blossom-compliance.example",
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    MUST(HEADER(optRes, "access-control-allow-headers", HEADER_DEFINED));
    MUST(HEADER_CONTAINS(optRes, "access-control-allow-headers", "Authorization"));
    // Spec requires "Authorization, *" at minimum — the `*` was previously unchecked.
    MUST(HEADER_CONTAINS(optRes, "access-control-allow-headers", "*"));

    MUST(HEADER(optRes, "access-control-allow-methods", HEADER_DEFINED));
    MUST(HEADER_CONTAINS(optRes, "access-control-allow-methods", "GET"));
    MUST(HEADER_CONTAINS(optRes, "access-control-allow-methods", "HEAD"));
    MUST(HEADER_CONTAINS(optRes, "access-control-allow-methods", "PUT"));
    MUST(HEADER_CONTAINS(optRes, "access-control-allow-methods", "DELETE"));

    // Spec: "Access-Control-Max-Age: 86400 MAY be set"
    MAY(HEADER(optRes, "access-control-max-age", HEADER_DEFINED), {
      featureDetected: optRes.headers.get("access-control-max-age") !== null,
    });
  }, { browserSkip: "CORS headers are not readable cross-origin in browsers" })

  // ── Error responses ───────────────────────────────────────────────
  // Spec: "Error responses (>=400) MAY include X-Reason header"
  .section("Error responses", async ({ baseUrl, MUST, SHOULD, MAY, GET, STATUS_ERROR, HEADER, HEADER_DEFINED, GREATER_THAN }) => {
    // Use a well-formed but absent sha256: BUD-01 defines no behaviour for arbitrary
    // non-sha256 paths, so asserting on those would be an invented requirement.
    const res = await GET(`/${"c".repeat(64)}`, { baseUrl });
    SHOULD(STATUS_ERROR(res, "error response has 4xx/5xx status"));

    // Spec: "MAY include a human-readable header X-Reason"
    const xReason = res.headers.get("x-reason");
    if (xReason !== null) {
      MUST(GREATER_THAN(xReason.length, 0, "X-Reason header is non-empty when present"));
    }
  })

  // ── 404 for non-existent blob ─────────────────────────────────────
  // Spec (01.md:54,81): "Servers SHOULD use the following status codes" — the 404
  // mapping lives in a SHOULD table, and that same table permits 401/403/429/503.
  // An auth-gated server (BUD-11) legitimately answers 401 here, so this is SHOULD.
  .section("404 for non-existent blob", async ({ baseUrl, SHOULD, GET, HEAD, STATUS }) => {
    const fakeHash = "a".repeat(64);
    SHOULD(STATUS(await GET(`/${fakeHash}`, { baseUrl }), 404, "GET /<sha256> returns 404 for non-existent blob"));

    const fakeHash2 = "b".repeat(64);
    SHOULD(STATUS(await HEAD(`/${fakeHash2}`, { baseUrl }), 404, "HEAD /<sha256> returns 404 for non-existent blob"));
  })

  // ── GET /<sha256> ─────────────────────────────────────────────────
  // Spec: "MUST return the contents of the blob in the response body"
  // Spec: "Content-Type header SHOULD be set to the appropriate MIME-type"
  // Spec: "MUST accept an optional file extension in the URL"
  // Spec: "MUST return the MIME type regardless of extension"
  .section("GET /<sha256>", async ({ baseUrl, MUST, SHOULD, GET, PUT_WITH_AUTH, STATUS, HEADER, HEADER_DEFINED, EQUALS, TRACK_UPLOAD, AUTH_REQUIRED }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: blob.data,
      headers: { "Content-Type": "image/png" },
      keyPair,
      t: "upload",
      x: [blob.sha256],
      sha256: blob.sha256,
    });

    TRACK_UPLOAD(blob.sha256, keyPair);
    const uploaded = MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload blob for BUD-01 tests"));
    if (uploaded) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
    }
    if (!uploaded) return;

    const getOpts = uploadRes.authRequired
      ? { baseUrl, headers: { Authorization: authHeader(buildAuthEvent(keyPair, { t: "get", x: [blob.sha256], server: baseUrl })) } }
      : { baseUrl };

    // MUST return 200
    MUST(STATUS(await GET(`/${blob.sha256}`, getOpts), 200, "GET /<sha256> returns 200 OK"));

    // MUST return correct blob body
    const bodyRes = await GET(`/${blob.sha256}`, getOpts);
    if (MUST(STATUS(bodyRes, 200, "GET /<sha256> response body matches uploaded blob — GET succeeds"))) {
      if (bodyRes.bodyBytes) {
        MUST(await HASH_MATCHES(bodyRes.bodyBytes, blob.sha256, "downloaded blob hash matches upload"));
      }
    }

    // Spec: "Regardless of the file extension, the server MUST return the MIME type
    // of the blob in the Content-Type header." This is a MUST, and the *value*
    // matters — previously only presence was checked, at SHOULD strength.
    const ctRes = await GET(`/${blob.sha256}`, getOpts);
    if (MUST(STATUS(ctRes, 200, "GET /<sha256> Content-Type header is set — GET succeeds"))) {
      MUST(HEADER(ctRes, "content-type", HEADER_DEFINED));
      MUST(HEADER_CONTAINS(ctRes, "content-type", "image/png"));
    }

    // MUST accept optional file extension
    MUST(STATUS(await GET(`/${blob.sha256}.png`, getOpts), 200, "GET /<sha256>.png accepts optional file extension"));

    // CORS on blob response
    if (IS_BROWSER) {
      SKIP("CORS header present on GET response", "Skipped in browser: CORS headers not readable cross-origin");
    } else {
      const corsRes = await GET(`/${blob.sha256}`, getOpts);
      if (MUST(STATUS(corsRes, 200, "CORS header present on GET response"))) {
        MUST(HEADER(corsRes, "access-control-allow-origin", "*"));
      }
    }

    // Redirect: if 3xx, MUST contain same sha256.
    // redirect:"manual" is required — the default "follow" transparently resolves the
    // 3xx, so the branch below could never be reached and the MUST was never verified.
    const redirRes = await GET(`/${blob.sha256}`, { ...getOpts, redirect: "manual" });
    if (redirRes.status >= 300 && redirRes.status < 400) {
      const location = redirRes.headers.get("location");
      MUST(DEFINED(location, "redirect has Location header"));
      if (location) MUST(CONTAINS(location, blob.sha256, "redirect URL contains same sha256 hash"));
    } else {
      MUST(STATUS(redirRes, 200, "redirect URLs contain same sha256 hash (no redirect)"));
    }

    // Endpoint accessibility
    MUST(STATUS(await GET(`/${blob.sha256}`, getOpts), 200, "blob retrieval endpoint is accessible at /<sha256>"));
  })

  // ── HEAD /<sha256> ────────────────────────────────────────────────
  // Spec: "MUST NOT return the blob in the response body"
  // Spec: "MUST respond with the same Content-Type and Content-Length as GET"
  // Spec: "MUST accept an optional file extension"
  .section("HEAD /<sha256>", async ({ baseUrl, MUST, MUST_NOT, GET, HEAD, STATUS, HEADER, HEADER_DEFINED, EQUALS, GREATER_THAN, TRACK_UPLOAD }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: blob.data,
      headers: { "Content-Type": "image/png" },
      keyPair,
      t: "upload",
      x: [blob.sha256],
      sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload blob for HEAD tests"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const getOpts = uploadRes.authRequired
      ? { baseUrl, headers: { Authorization: authHeader(buildAuthEvent(keyPair, { t: "get", x: [blob.sha256], server: baseUrl })) } }
      : { baseUrl };

    // MUST return 200
    MUST(STATUS(await HEAD(`/${blob.sha256}`, getOpts), 200, "HEAD /<sha256> returns 200 OK for existing blob"));

    // MUST return same Content-Type as GET
    const getRes = await GET(`/${blob.sha256}`, getOpts);
    const headRes = await HEAD(`/${blob.sha256}`, getOpts);
    if (MUST(STATUS(headRes, 200, "HEAD returns same Content-Type as GET")) && getRes.status === 200) {
      MUST(EQUALS(headRes.headers.get("content-type"), getRes.headers.get("content-type"), "HEAD Content-Type matches GET Content-Type"));
    }

    // MUST return Content-Length — spec requires the *same* value as GET, so compare
    // against both the GET response and the known blob size, not just presence.
    const clRes = await HEAD(`/${blob.sha256}`, getOpts);
    if (MUST(STATUS(clRes, 200, "HEAD returns Content-Length header"))) {
      const cl = clRes.headers.get("content-length");
      MUST(DEFINED(cl, "Content-Length header present"));
      if (cl) MUST(EQUALS(Number(cl), blob.data.length, "HEAD Content-Length matches blob size"));
      if (cl && getRes.status === 200) {
        const getCl = getRes.headers.get("content-length");
        if (getCl) MUST(EQUALS(cl, getCl, "HEAD Content-Length matches GET Content-Length"));
      }
      if (cl) MUST(GREATER_THAN(Number(cl), 0, "Content-Length > 0"));
    }

    // MUST NOT return blob body.
    // Per the Fetch standard a HEAD response body is always null, so a body actually
    // sent by the server is not observable here — asserting body.length === 0 was a
    // tautology that could never fail. Record an explicit skip instead of a fake pass.
    const bodyRes = await HEAD(`/${blob.sha256}`, getOpts);
    if (MUST(STATUS(bodyRes, 200, "HEAD does not return blob body"))) {
      SKIP(
        "HEAD response body is empty",
        "Not observable via fetch() — HEAD response bodies are discarded by the platform",
      );
    }

    // MUST accept optional file extension
    MUST(STATUS(await HEAD(`/${blob.sha256}.png`, getOpts), 200, "HEAD accepts optional file extension in URL"));
  })

  // ── Range requests ────────────────────────────────────────────────
  // Spec: "servers should support range requests on GET /<sha256>"
  // Spec: "signal support using accept-ranges: bytes and content-length on HEAD"
  .section("Range requests", async ({ baseUrl, MUST, SHOULD, GET, HEAD, STATUS, HEADER_CONTAINS, HEADER_DEFINED, ONE_OF, DEFINED, CONTAINS, TRACK_UPLOAD }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: blob.data,
      headers: { "Content-Type": "image/png" },
      keyPair,
      t: "upload",
      x: [blob.sha256],
      sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload blob for range tests"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const getOpts = uploadRes.authRequired
      ? { baseUrl, headers: { Authorization: authHeader(buildAuthEvent(keyPair, { t: "get", x: [blob.sha256], server: baseUrl })) } }
      : { baseUrl };

    // HEAD signals accept-ranges: bytes
    const headRes = await HEAD(`/${blob.sha256}`, getOpts);
    if (SHOULD(STATUS(headRes, 200, "HEAD response includes accept-ranges: bytes"))) {
      // Absence of accept-ranges is exactly the SHOULD-failure case, so assert
      // unconditionally — the previous `if (ar !== null)` guard silently passed
      // servers that never signal range support at all.
      SHOULD(HEADER_CONTAINS(headRes, "accept-ranges", "bytes"));
    }

    // GET with Range header
    const rangeRes = await GET(`/${blob.sha256}`, {
      ...getOpts,
      headers: { ...getOpts?.headers, Range: "bytes=0-9" },
    });
    if (SHOULD(ONE_OF(rangeRes.status, [200, 206], "GET with Range header returns 200 or 206"))) {
      if (rangeRes.status === 206) {
        const cr = rangeRes.headers.get("content-range");
        MUST(DEFINED(cr, "206 response has Content-Range header"));
        if (cr) MUST(CONTAINS(cr, "bytes", "Content-Range contains 'bytes'"));
      }
    }
  })

  // ── Sunset header (Optional) ──────────────────────────────────────
  // Spec: "Servers MAY include the Sunset HTTP response header"
  .section("Sunset header (Optional)", async ({ baseUrl, MAY, GET, PUT_WITH_AUTH, STATUS, HEADER, HEADER_DEFINED, GREATER_THAN, TRACK_UPLOAD }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: blob.data,
      headers: { "Content-Type": "image/png" },
      keyPair,
      t: "upload",
      x: [blob.sha256],
      sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload blob for Sunset test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const getOpts = uploadRes.authRequired
      ? { baseUrl, headers: { Authorization: authHeader(buildAuthEvent(keyPair, { t: "get", x: [blob.sha256], server: baseUrl })) } }
      : { baseUrl };

    const res = await GET(`/${blob.sha256}`, getOpts);
    if (MUST(STATUS(res, 200, "Sunset header test — GET succeeds"))) {
      const sunset = res.headers.get("sunset");
      if (sunset !== null) {
        MAY(GREATER_THAN(new Date(sunset).getTime(), 0, "Sunset header is valid HTTP date format"), {
          featureDetected: true,
        });
      } else {
        MAY(HEADER(res, "sunset", HEADER_DEFINED), { featureDetected: false });
      }
    }
  })

  // ── Content-Type default ──────────────────────────────────────────
  // Spec: "If the server does not know the MIME type, it MUST default to application/octet-stream"
  .section("Content-Type default", async ({ baseUrl, MUST, SHOULD, GET, PUT_WITH_AUTH, STATUS, HEADER, HEADER_DEFINED, HEADER_CONTAINS, TRACK_UPLOAD }) => {
    const keyPair = generateKeyPair();
    const data = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    const hash = await sha256Hex(data);
    // Deliberately upload with NO Content-Type so the server genuinely cannot infer
    // the MIME type. Previously this sent "application/octet-stream" explicitly,
    // which meant the "defaults to" requirement was never actually exercised.
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: data,
      keyPair,
      t: "upload",
      x: [hash],
      sha256: hash,
    });
    TRACK_UPLOAD(hash, keyPair);
    // Servers MAY refuse to store blobs whose MIME type they can't determine
    // (e.g. 415 unsupported media type). That's a storage policy, not a violation
    // of the "default to application/octet-stream" retrieval requirement — if we
    // can't get such a blob stored, the requirement simply isn't exercisable here.
    if (!isUploadSuccess(uploadRes.status)) {
      SKIP(
        "Content-Type defaults to application/octet-stream",
        `Server rejected a blob with no Content-Type (status ${uploadRes.status}) — requirement not exercisable`,
      );
      return;
    }
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const getOpts = uploadRes.authRequired
      ? { baseUrl, headers: { Authorization: authHeader(buildAuthEvent(keyPair, { t: "get", x: [hash], server: baseUrl })) } }
      : { baseUrl };

    const getRes = await GET(`/${hash}`, getOpts);
    if (MUST(STATUS(getRes, 200, "Content-Type defaults to application/octet-stream — GET succeeds"))) {
      MUST(HEADER(getRes, "content-type", HEADER_DEFINED));
      // Assert the actual value, which is the requirement under test.
      MUST(HEADER_CONTAINS(getRes, "content-type", "application/octet-stream"));
    }
  })

  // ── Upload endpoint at /upload ────────────────────────────────────
  // Spec: "All endpoints MUST be served from the root of the domain"
  .section("Upload endpoint at /upload", async ({ baseUrl, MUST, PUT_WITH_AUTH, STATUS, TRACK_UPLOAD, AUTH_REQUIRED }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: blob.data,
      headers: { "Content-Type": "image/png" },
      keyPair,
      t: "upload",
      x: [blob.sha256],
      sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload endpoint is accessible at /upload"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
    }
  })

  .build();
