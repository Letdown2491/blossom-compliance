import {
  BudTest,
  MUST,
  SHOULD,
  MAY,
  SKIP,
  ONE_OF,
  PUT,
  PUT_WITH_AUTH,
  HEAD,
  STATUS,
  DESCRIPTOR,
  DESCRIPTOR_FIELDS,
  HEADER,
  HEADER_DEFINED,
  GREATER_THAN,
  EQUALS,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
  NOT_IMPLEMENTED_STATUS,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { apiRequest } from "./helpers/http.ts";

export const budId = "BUD-05";
export const mandatory = false;
export const description = "Media Optimization";

export const { run } = BudTest("BUD-05", false)
  .implemented({
    name: "PUT /media endpoint exists",
    check: async (baseUrl) => {
      const keyPair = generateKeyPair();
      const blob = await generateTestImage(baseUrl);
      const auth = buildAuthEvent(keyPair, { t: "media", x: [blob.sha256], server: baseUrl });
      const res = await apiRequest("PUT", "/media", {
        baseUrl,
        body: blob.data,
        headers: { Authorization: authHeader(auth), "Content-Type": "image/png", "Content-Length": String(blob.size) },
      });
      return !NOT_IMPLEMENTED_STATUS.includes(res.status);
    },
  })

  // ── PUT /media ─────────────────────────────────────────────────────────
  // Spec: "The PUT /media endpoint MUST accept binary data in the request body"
  // Spec: "On success, the endpoint MUST respond with either 200 OK or 201 Created
  //        and a Blob Descriptor in the response body"
  .section("PUT /media", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, STATUS, DESCRIPTOR, DESCRIPTOR_FIELDS,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const uploadRes = await PUT_WITH_AUTH("/media", {
      baseUrl,
      body: blob.data,
      headers: { "Content-Type": "image/png", "Content-Length": String(blob.size) },
      keyPair,
      t: "media",
      x: [blob.sha256],
      sha256: blob.sha256,
    });

    // Spec: "MUST accept binary data" → success status
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [200, 201], "PUT /media returns 200 or 201"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    // Spec: "MUST respond with a Blob Descriptor"
    const descCheck = DESCRIPTOR(uploadRes, "response is a valid Blob Descriptor");
    if (!MUST(descCheck)) return;
    MUST(DESCRIPTOR_FIELDS(descCheck.descriptor, "descriptor has url, sha256, size, type, uploaded"));
  })

  // ── PUT /media X-SHA-256 header ────────────────────────────────────────
  // Spec: "Clients MAY provide an X-SHA-256 header"
  // Spec: "409 Conflict - The provided X-SHA-256 does not match the request body"
  .section("PUT /media X-SHA-256", async ({
    baseUrl, MUST, SHOULD, ONE_OF, PUT, PUT_WITH_AUTH, STATUS, DESCRIPTOR,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload with correct X-SHA-256
    const uploadRes = await PUT_WITH_AUTH("/media", {
      baseUrl,
      body: blob.data,
      headers: { "Content-Type": "image/png", "Content-Length": String(blob.size), "X-SHA-256": blob.sha256 },
      keyPair,
      t: "media",
      x: [blob.sha256],
      sha256: blob.sha256,
    });

    TRACK_UPLOAD(blob.sha256, keyPair);
    if (MUST(STATUS(uploadRes, [200, 201], "X-SHA-256 header accepted"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
      SHOULD(DESCRIPTOR(uploadRes, "returns Blob Descriptor with X-SHA-256"));
    }

    // Upload with mismatched X-SHA-256 — use fresh data so the server
    // can't short-circuit with "blob already exists"
    const freshBlob = await generateTestImage(baseUrl);
    const wrongHash = "0".repeat(64);
    const wrongAuth = buildAuthEvent(keyPair, { t: "media", x: [wrongHash], server: baseUrl });
    const conflictRes = await apiRequest("PUT", "/media", {
      baseUrl,
      body: freshBlob.data,
      headers: {
        Authorization: authHeader(wrongAuth),
        "Content-Type": "image/png",
        "Content-Length": String(freshBlob.size),
        "X-SHA-256": wrongHash,
      },
    });

    // Spec: "A server MAY use this value to enforce rejection policies", and the 409
    // mapping lives in a SHOULD table. A server that ignores X-SHA-256 and stores the
    // blob under its real hash is compliant — so accept success too, but track the
    // blob for cleanup in that case so it doesn't leak.
    SHOULD(ONE_OF(conflictRes.status, [409, 400, 401, 403], "X-SHA-256 mismatch returns 409 Conflict"));
    if (conflictRes.status >= 200 && conflictRes.status < 300) {
      TRACK_UPLOAD(freshBlob.sha256, keyPair);
    }
  })

  // ── HEAD /media ────────────────────────────────────────────────────────
  // Spec: "Servers MAY implement HEAD /media as an optimization step"
  // Spec: "MUST use the X-SHA-256, X-Content-Type and X-Content-Length headers"
  // Spec: "411 Length Required - A required X-Content-Length header is missing"
  .section("HEAD /media", async ({
    baseUrl, MUST, SHOULD, MAY, HEAD, STATUS, HEADER, HEADER_DEFINED,
    GREATER_THAN,
  }) => {
    const keyPair = generateKeyPair();

    // HEAD with all headers — spec says 200 OK means upload would be accepted
    const hash1 = "d".repeat(64);
    const auth1 = buildAuthEvent(keyPair, { t: "media", x: [hash1], server: baseUrl });
    const headRes1 = await HEAD("/media", {
      baseUrl,
      headers: { Authorization: authHeader(auth1), "X-SHA-256": hash1, "X-Content-Type": "image/png", "X-Content-Length": "1024" },
    });

    // This is MAY — server might not implement HEAD /media
    MAY(STATUS(headRes1, 200, "HEAD /media with all headers returns 200"), { featureDetected: headRes1.status !== 404 });

    // HEAD returns no body — not observable via fetch() (the platform discards HEAD
    // response bodies), so this can never fail. Skip rather than report a fake pass.
    if (headRes1.status === 200) {
      SKIP(
        "HEAD /media returns no body",
        "Not observable via fetch() — HEAD response bodies are discarded by the platform",
      );
    }

    // HEAD without X-Content-Length → 411
    const hash2 = "1".repeat(64);
    const auth2 = buildAuthEvent(keyPair, { t: "media", x: [hash2], server: baseUrl });
    const headRes2 = await HEAD("/media", {
      baseUrl,
      headers: { Authorization: authHeader(auth2), "X-SHA-256": hash2, "X-Content-Type": "image/png" },
    });

    MAY(STATUS(headRes2, 411, "HEAD /media missing X-Content-Length returns 411"), { featureDetected: headRes2.status !== 404 });

    // HEAD error with X-Reason — must be human-readable if present
    const hash3 = "2".repeat(64);
    const auth3 = buildAuthEvent(keyPair, { t: "media", x: [hash3], server: baseUrl });
    const headRes3 = await HEAD("/media", {
      baseUrl,
      headers: { Authorization: authHeader(auth3), "X-SHA-256": hash3, "X-Content-Type": "image/png", "X-Content-Length": "999999999999" },
    });

    if (headRes3.status >= 400) {
      const reason = headRes3.headers.get("x-reason");
      if (reason !== null) {
        SHOULD(GREATER_THAN(reason.length, 0, "X-Reason header is human-readable when present"));
      }
    }
  })

  .build();
