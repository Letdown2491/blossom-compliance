import {
  BudTest,
  MUST,
  MUST_NOT,
  SHOULD,
  PUT,
  PUT_WITH_AUTH,
  GET,
  GET_WITH_AUTH,
  DELETE,
  DELETE_WITH_AUTH,
  STATUS,
  STATUS_ERROR,
  DESCRIPTOR,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
  EQUALS,
  ONE_OF,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader, authHeaderStandardBase64 } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { apiRequest } from "./helpers/http.ts";
import { finalizeEvent, type EventTemplate } from "nostr-tools";

export const budId = "BUD-11";
export const mandatory = false;
export const description = "Nostr Authorization";

export const { run } = BudTest("BUD-11", false)
  .implemented({
    name: "Server uses nostr authorization",
    check: async (baseUrl) => {
      // Try an unauthenticated PUT /upload — if server returns 401,
      // it uses auth. If it returns 200/201, it also supports auth (just optional).
      // Only skip if endpoints return 404.
      const keyPair = generateKeyPair();
      const blob = await generateTestImage(baseUrl);
      const res = await apiRequest("PUT", "/upload", {
        baseUrl,
        body: blob.data,
        headers: { "Content-Type": "image/png", "X-SHA-256": blob.sha256 },
      });
      // 404 means the server doesn't have /upload at all (broken)
      return res.status !== 404;
    },
  })

  // ── Expired token rejected ─────────────────────────────────────────────
  // Spec: "An expiration tag MUST be present and set to a Unix timestamp in the future"
  .section("Expired token rejected", async ({
    baseUrl, MUST, MUST_NOT, PUT, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Create token with expiration in the past
    const pastExp = Math.floor(Date.now() / 1000) - 3600;
    const template: EventTemplate = {
      kind: 24242,
      created_at: Math.floor(Date.now() / 1000) - 7200,
      tags: [["t", "upload"], ["expiration", String(pastExp)], ["x", blob.sha256]],
      content: "Expired token",
    };
    const expiredAuth = finalizeEvent(template, keyPair.sk);
    const res = await apiRequest("PUT", "/upload", {
      baseUrl,
      body: blob.data,
      headers: { Authorization: authHeader(expiredAuth), "Content-Type": "image/png", "X-SHA-256": blob.sha256 },
    });

    MUST(STATUS(res, [400, 401, 403], "expired token is rejected with 400/401/403"));
  })

  // ── Wrong t tag rejected ───────────────────────────────────────────────
  // Spec: "The t tag MUST contain a verb matching the intended action"
  .section("Wrong t tag rejected", async ({
    baseUrl, MUST, MUST_NOT, PUT, STATUS,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Use t="delete" for an upload endpoint — must be rejected
    const wrongAuth = buildAuthEvent(keyPair, { t: "delete", x: [blob.sha256], server: baseUrl });
    const res = await apiRequest("PUT", "/upload", {
      baseUrl,
      body: blob.data,
      headers: { Authorization: authHeader(wrongAuth), "Content-Type": "image/png", "X-SHA-256": blob.sha256 },
    });

    MUST(STATUS(res, [400, 401, 403], "wrong t tag verb is rejected with 400/401/403"));
  })

  // ── Standard base64 accepted ───────────────────────────────────────────
  // Spec: "the authorization token MUST be encoded as Base64 URL-safe"
  // But servers SHOULD also accept standard base64 per common practice
  .section("Standard base64 encoding", async ({
    baseUrl, SHOULD, PUT, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const auth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });
    const res = await apiRequest("PUT", "/upload", {
      baseUrl,
      body: blob.data,
      headers: { Authorization: authHeaderStandardBase64(auth), "Content-Type": "image/png", "X-SHA-256": blob.sha256 },
    });

    TRACK_UPLOAD(blob.sha256, keyPair);
    if (SHOULD(STATUS(res, [200, 201], "standard base64 auth token accepted"))) {
      AUTH_REQUIRED();
    }
  })

  // ── DELETE requires correct x tag ──────────────────────────────────────
  // Spec: "If the endpoint requires x tags, the server MUST verify that at
  //        least one x tag matches the blob hash implied by the endpoint"
  .section("DELETE requires correct x tag", async ({
    baseUrl, MUST, PUT_WITH_AUTH, DELETE, STATUS, ONE_OF,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob.sha256], sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    // DELETE without auth → 401
    const noAuthRes = await DELETE(`/${blob.sha256}`, { baseUrl });
    MUST(STATUS(noAuthRes, 401, "DELETE without auth returns 401"));

    // DELETE with wrong x tag → 401/403
    const wrongHash = "e".repeat(64);
    const wrongXAuth = buildAuthEvent(keyPair, { t: "delete", x: [wrongHash], server: baseUrl });
    const wrongXRes = await apiRequest("DELETE", `/${blob.sha256}`, {
      baseUrl,
      headers: { Authorization: authHeader(wrongXAuth) },
    });
    MUST(ONE_OF(wrongXRes.status, [401, 403], "DELETE with wrong x tag returns 401 or 403"));
  })

  // ── GET /list/<pubkey> authorization ────────────────────────────────────
  // Spec: t="list" required, no x tag applicable
  .section("GET /list/<pubkey> authorization", async ({
    baseUrl, MUST, GET, STATUS,
  }) => {
    const keyPair = generateKeyPair();

    // Without auth → 401
    const noAuthRes = await GET(`/list/${keyPair.pk}`, { baseUrl });
    MUST(STATUS(noAuthRes, 401, "GET /list without auth returns 401"));

    // With t=list auth → 200
    const listAuth = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
    const authRes = await apiRequest("GET", `/list/${keyPair.pk}`, {
      baseUrl,
      headers: { Authorization: authHeader(listAuth) },
    });
    MUST(STATUS(authRes, 200, "GET /list with t=list auth returns 200"));
  })

  // ── PUT /upload with t=upload auth ──────────────────────────────────────
  // Spec: t="upload" required, x tag required matching X-SHA-256
  .section("PUT /upload authorization", async ({
    baseUrl, MUST, PUT_WITH_AUTH, STATUS, DESCRIPTOR,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob.sha256], sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (MUST(STATUS(uploadRes, [200, 201], "PUT /upload with t=upload succeeds"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
      MUST(DESCRIPTOR(uploadRes, "returns Blob Descriptor"));
    }
  })

  // ── PUT /mirror authorization ──────────────────────────────────────────
  // Spec: t="upload" required, x tag required matching mirrored blob hash
  .section("PUT /mirror authorization", async ({
    baseUrl, MUST, PUT_WITH_AUTH, PUT, STATUS, DESCRIPTOR,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob.sha256], sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes);
    if (!descCheck.descriptor) return;

    // Mirror with t=upload auth
    const mirrorAuth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });
    const mirrorRes = await apiRequest("PUT", "/mirror", {
      baseUrl,
      body: JSON.stringify({ url: descCheck.descriptor.url }),
      headers: { Authorization: authHeader(mirrorAuth), "Content-Type": "application/json" },
    });
    MUST(STATUS(mirrorRes, [200, 201], "PUT /mirror with t=upload auth succeeds"));
  })

  // ── PUT /media authorization ───────────────────────────────────────────
  // Spec: t="media" required, x tag required matching X-SHA-256
  .section("PUT /media authorization", async ({
    baseUrl, MUST, PUT_WITH_AUTH, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const uploadRes = await PUT_WITH_AUTH("/media", {
      baseUrl, body: blob.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "media", x: [blob.sha256], sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (MUST(STATUS(uploadRes, [200, 201], "PUT /media with t=media succeeds"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
    }
  })

  // ── DELETE /<sha256> with correct auth ─────────────────────────────────
  // Spec: t="delete" required, x tag required matching URL sha256
  .section("DELETE /<sha256> with correct auth", async ({
    baseUrl, MUST, PUT_WITH_AUTH, STATUS, ONE_OF,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob.sha256], sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    // DELETE with correct auth
    const deleteAuth = buildAuthEvent(keyPair, { t: "delete", x: [blob.sha256], server: baseUrl });
    const deleteRes = await apiRequest("DELETE", `/${blob.sha256}`, {
      baseUrl,
      headers: { Authorization: authHeader(deleteAuth) },
    });
    MUST(ONE_OF(deleteRes.status, [200, 204], "DELETE with t=delete and correct x tag returns 200/204"));
  })

  .build();
