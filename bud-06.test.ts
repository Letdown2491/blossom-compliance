import {
  BudTest,
  MUST,
  SHOULD,
  MAY,
  SKIP,
  HEAD,
  PUT_WITH_AUTH,
  STATUS,
  STATUS_ERROR,
  GREATER_THAN,
  EQUALS,
  DEFINED,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
  NOT_IMPLEMENTED_STATUS,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";

export const budId = "BUD-06";
export const mandatory = false;
export const description = "Upload Requirements";

export const { run } = BudTest("BUD-06", false)
  .implemented({
    name: "HEAD /upload endpoint exists",
    check: async (baseUrl) => {
      const keyPair = generateKeyPair();
      const hash = "a".repeat(64);
      const auth = buildAuthEvent(keyPair, { t: "upload", x: [hash], server: baseUrl });
      const res = await HEAD("/upload", {
        baseUrl,
        headers: { Authorization: authHeader(auth), "X-SHA-256": hash, "X-Content-Type": "image/png", "X-Content-Length": "100" },
      });
      // 405/501 also mean "not implemented" — treating them as implemented
      // produced a wall of spurious failures.
      return !NOT_IMPLEMENTED_STATUS.includes(res.status);
    },
  })

  // ── HEAD /upload with valid headers ────────────────────────────────────
  // Spec: "200 OK - Based on the supplied headers and current server policy,
  //        the upload would be accepted"
  // Spec: "HEAD responses do not include a message body"
  .section("HEAD /upload with valid headers", async ({
    baseUrl, MUST, SHOULD, HEAD, STATUS, EQUALS,
  }) => {
    const keyPair = generateKeyPair();
    const hash = "a".repeat(64);
    const auth = buildAuthEvent(keyPair, { t: "upload", x: [hash], server: baseUrl });

    const res = await HEAD("/upload", {
      baseUrl,
      headers: { Authorization: authHeader(auth), "X-SHA-256": hash, "X-Content-Type": "image/png", "X-Content-Length": "184292" },
    });

    // Spec (06.md:24): "Servers SHOULD use the following status codes" — 200 comes from
    // a SHOULD table, and 402 (BUD-07) or 403 are equally valid preflight answers.
    SHOULD(STATUS(res, 200, "HEAD /upload with valid headers returns 200"));
    // Body emptiness is not observable via fetch() for HEAD — see note in bud-01.
    SKIP(
      "HEAD /upload returns no body",
      "Not observable via fetch() — HEAD response bodies are discarded by the platform",
    );
  })

  // ── HEAD /upload validation ────────────────────────────────────────────
  // Spec: "411 Length Required - A required X-Content-Length header is missing"
  // Spec: "400 Bad Request - The request headers are malformed"
  // Spec: "413 Content Too Large - The blob would exceed server size limits"
  .section("HEAD /upload validation", async ({
    baseUrl, MUST, SHOULD, ONE_OF, HEAD, STATUS, STATUS_ERROR, GREATER_THAN,
  }) => {
    const keyPair = generateKeyPair();

    // Missing X-Content-Length → 411
    {
      const hash = "d".repeat(64);
      const auth = buildAuthEvent(keyPair, { t: "upload", x: [hash], server: baseUrl });
      const res = await HEAD("/upload", {
        baseUrl,
        headers: { Authorization: authHeader(auth), "X-SHA-256": hash, "X-Content-Type": "image/png" },
      });
      // SHOULD: 06.md:24 status codes are a SHOULD table, not a MUST.
      SHOULD(STATUS(res, 411, "missing X-Content-Length returns 411"));
    }

    // Missing X-SHA-256 → 400
    {
      const auth = buildAuthEvent(keyPair, { t: "upload", x: ["b".repeat(64)], server: baseUrl });
      const res = await HEAD("/upload", {
        baseUrl,
        headers: { Authorization: authHeader(auth), "X-Content-Type": "image/png", "X-Content-Length": "100" },
      });
      // The spec defines no status for a missing X-SHA-256 (only 411 for a missing
      // X-Content-Length; 400 is "headers are malformed"). Only assert it is an error.
      SHOULD(STATUS_ERROR(res, "missing X-SHA-256 returns an error status"));
    }

    // Malformed X-SHA-256 → 400
    {
      const auth = buildAuthEvent(keyPair, { t: "upload", x: ["not-a-hash"], server: baseUrl });
      const res = await HEAD("/upload", {
        baseUrl,
        headers: { Authorization: authHeader(auth), "X-SHA-256": "not-a-hash", "X-Content-Type": "image/png", "X-Content-Length": "100" },
      });
      SHOULD(STATUS(res, 400, "malformed X-SHA-256 returns 400"));
    }

    // Too large → 413
    {
      const hash = "f".repeat(64);
      const auth = buildAuthEvent(keyPair, { t: "upload", x: [hash], server: baseUrl });
      const res = await HEAD("/upload", {
        baseUrl,
        headers: { Authorization: authHeader(auth), "X-SHA-256": hash, "X-Content-Type": "image/png", "X-Content-Length": "999999999999999" },
      });
      // Spec's 413 is "would exceed *server* size limits" — a server with no size
      // limit may legitimately return 200, so accept either.
      SHOULD(ONE_OF(res.status, [413, 200], "very large X-Content-Length returns 413 (or 200 if no size limit)"));
    }

    // X-Reason header on error is human-readable
    {
      const hash = "3".repeat(64);
      const auth = buildAuthEvent(keyPair, { t: "upload", x: [hash], server: baseUrl });
      const res = await HEAD("/upload", {
        baseUrl,
        headers: { Authorization: authHeader(auth), "X-SHA-256": hash, "X-Content-Type": "image/png", "X-Content-Length": "999999999999" },
      });
      if (res.status >= 400) {
        const reason = res.headers.get("x-reason");
        if (reason !== null) {
          SHOULD(GREATER_THAN(reason.length, 0, "X-Reason header is human-readable when present"));
        }
      }
    }
  })

  // ── HEAD /upload then PUT /upload ──────────────────────────────────────
  // Spec: "After receiving 200 OK from HEAD /upload, clients MUST still be
  //        prepared for PUT /upload to return either 200 OK or 201 Created"
  .section("HEAD /upload then PUT /upload", async ({
    baseUrl, MUST, SHOULD, HEAD, PUT_WITH_AUTH, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const auth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });
    const headRes = await HEAD("/upload", {
      baseUrl,
      headers: { Authorization: authHeader(auth), "X-SHA-256": blob.sha256, "X-Content-Type": "image/png", "X-Content-Length": String(blob.size) },
    });

    // SHOULD: status codes come from a SHOULD table; 402/403 are valid answers.
    SHOULD(STATUS(headRes, 200, "HEAD /upload returns 200 for valid blob"));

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
    if (MUST(STATUS(uploadRes, [200, 201], "PUT /upload after HEAD succeeds"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
    }
  })

  .build();
