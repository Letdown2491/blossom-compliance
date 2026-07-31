import {
  BudTest,
  MUST,
  MUST_NOT,
  SHOULD,
  MAY,
  SKIP,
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
  NOT_IMPLEMENTED_STATUS,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader, authHeaderStandardBase64 } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { apiRequest } from "./helpers/http.ts";
import { finalizeEvent, type EventTemplate } from "nostr-tools";

export const budId = "BUD-11";
export const mandatory = false;
export const description = "Nostr Authorization";

/**
 * BUD-11: "Authorization tokens are optional; servers MAY require them."
 * The token-validation rules only bind on servers that actually enforce auth.
 * Probe PUT /upload unauthenticated: a 401 means auth is enforced.
 * Without this gate, open servers failed every "MUST reject" assertion.
 */
async function enforcesUploadAuth(baseUrl: string): Promise<boolean> {
  const blob = await generateTestImage(baseUrl);
  const res = await apiRequest("PUT", "/upload", {
    baseUrl,
    body: blob.data,
    headers: { "Content-Type": "image/png", "X-SHA-256": blob.sha256 },
  });
  return res.status === 401;
}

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
    baseUrl, MUST, MUST_NOT, SKIP, PUT, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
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

    if (await enforcesUploadAuth(baseUrl)) {
      MUST(STATUS(res, [400, 401, 403], "expired token is rejected with 400/401/403"));
    } else {
      SKIP("expired token is rejected with 400/401/403", "Server does not require authorization on PUT /upload");
      if (res.status === 200 || res.status === 201) TRACK_UPLOAD(blob.sha256, keyPair);
    }
  })

  // ── Wrong t tag rejected ───────────────────────────────────────────────
  // Spec: "The t tag MUST contain a verb matching the intended action"
  .section("Wrong t tag rejected", async ({
    baseUrl, MUST, MUST_NOT, SKIP, PUT, STATUS, TRACK_UPLOAD,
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

    if (await enforcesUploadAuth(baseUrl)) {
      MUST(STATUS(res, [400, 401, 403], "wrong t tag verb is rejected with 400/401/403"));
    } else {
      SKIP("wrong t tag verb is rejected with 400/401/403", "Server does not require authorization on PUT /upload");
      if (res.status === 200 || res.status === 201) TRACK_UPLOAD(blob.sha256, keyPair);
    }
  })

  // ── Standard base64 (informational) ────────────────────────────────────
  // Spec: the token "MUST be encoded as Base64 URL-safe without padding".
  // There is NO requirement to also accept standard base64 — a server that
  // rejects it is arguably MORE compliant. Recorded as informational only.
  .section("Standard base64 encoding", async ({
    baseUrl, MAY, SHOULD, PUT, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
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
    MAY(STATUS(res, [200, 201], "standard base64 auth token also accepted (not required by spec)"), {
      featureDetected: res.status === 200 || res.status === 201,
    });
  })

  // ── DELETE requires correct x tag ──────────────────────────────────────
  // Spec: "If the endpoint requires x tags, the server MUST verify that at
  //        least one x tag matches the blob hash implied by the endpoint"
  .section("DELETE requires correct x tag", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, DELETE, STATUS, ONE_OF,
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

    // DELETE without auth → 401 (only if the server enforces auth at all; BUD-11
    // makes authorization a MAY, so an open server returning 200 is compliant)
    const noAuthRes = await DELETE(`/${blob.sha256}`, { baseUrl });
    SHOULD(STATUS(noAuthRes, 401, "DELETE without auth returns 401"));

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
    baseUrl, MUST, SHOULD, SKIP, GET, STATUS,
  }) => {
    const keyPair = generateKeyPair();

    // Without auth → 401 (authorization is a MAY per BUD-11)
    const noAuthRes = await GET(`/list/${keyPair.pk}`, { baseUrl });
    SHOULD(STATUS(noAuthRes, 401, "GET /list without auth returns 401"));

    // With t=list auth → 200
    const listAuth = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
    const authRes = await apiRequest("GET", `/list/${keyPair.pk}`, {
      baseUrl,
      headers: { Authorization: authHeader(listAuth) },
    });
    // /list is BUD-12 and explicitly optional — don't fail servers that lack it.
    if (NOT_IMPLEMENTED_STATUS.includes(authRes.status)) {
      SKIP("GET /list with t=list auth returns 200", "Server does not implement GET /list (BUD-12)");
    } else {
      MUST(STATUS(authRes, 200, "GET /list with t=list auth returns 200"));
    }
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
    baseUrl, MUST, SKIP, PUT_WITH_AUTH, PUT, STATUS, DESCRIPTOR,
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
    // /mirror is BUD-04 and optional.
    if (NOT_IMPLEMENTED_STATUS.includes(mirrorRes.status)) {
      SKIP("PUT /mirror with t=upload auth succeeds", "Server does not implement PUT /mirror (BUD-04)");
    } else {
      MUST(STATUS(mirrorRes, [200, 201], "PUT /mirror with t=upload auth succeeds"));
    }
  })

  // ── PUT /media authorization ───────────────────────────────────────────
  // Spec: t="media" required, x tag required matching X-SHA-256
  .section("PUT /media authorization", async ({
    baseUrl, MUST, SKIP, PUT_WITH_AUTH, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    const uploadRes = await PUT_WITH_AUTH("/media", {
      baseUrl, body: blob.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "media", x: [blob.sha256], sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    // /media is BUD-05 and optional.
    if (NOT_IMPLEMENTED_STATUS.includes(uploadRes.status)) {
      SKIP("PUT /media with t=media succeeds", "Server does not implement PUT /media (BUD-05)");
    } else if (MUST(STATUS(uploadRes, [200, 201], "PUT /media with t=media succeeds"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
    }
  })

  // ── Server tag scoping ─────────────────────────────────────────────────
  // Spec: "If one or more `server` tags are present, the server MUST verify
  //        that its domain name appears in at least one `server` tag"
  .section("Server tag scoping", async ({
    baseUrl, MUST, MUST_NOT, SHOULD, SKIP, PUT_WITH_AUTH, PUT, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Extract domain from baseUrl (e.g., "https://cdn.example.com:8080" → "cdn.example.com:8080" or "cdn.example.com")
    // Spec: the server tag value is a lowercase DOMAIN NAME only — no port, no scheme.
    const urlObj = new URL(baseUrl);
    const serverDomain = urlObj.hostname.toLowerCase();

    // Test 1: Token with matching server tag should work
    const matchingServerAuth = buildAuthEvent(keyPair, {
      t: "upload",
      x: [blob.sha256],
      server: serverDomain,
    });
    const matchingRes = await apiRequest("PUT", "/upload", {
      baseUrl,
      body: blob.data,
      headers: {
        Authorization: authHeader(matchingServerAuth),
        "Content-Type": "image/png",
        "X-SHA-256": blob.sha256,
      },
    });
    // A correctly-scoped token MUST NOT be rejected for server-tag reasons.
    // (Previously this branched on the status and then re-asserted that same status,
    // so a server wrongly rejecting a valid token was recorded as a PASS.)
    if (matchingRes.status === 200 || matchingRes.status === 201) {
      TRACK_UPLOAD(blob.sha256, keyPair);
    }
    MUST(STATUS(matchingRes, [200, 201], "token with matching server tag is accepted"));

    // Test 2: Token with wrong server tag should be rejected
    const wrongServerAuth = buildAuthEvent(keyPair, {
      t: "upload",
      x: [blob.sha256],
      server: "wrong.example.com",
    });
    const wrongServerRes = await apiRequest("PUT", "/upload", {
      baseUrl,
      body: blob.data,
      headers: {
        Authorization: authHeader(wrongServerAuth),
        "Content-Type": "image/png",
        "X-SHA-256": blob.sha256,
      },
    });
    // Spec rule 5 is a MUST ("the server MUST verify that its domain name appears in
    // at least one server tag") — but it only binds on servers that enforce auth.
    if (await enforcesUploadAuth(baseUrl)) {
      MUST(STATUS(wrongServerRes, [400, 401, 403], "token with wrong server tag is rejected"));
    } else {
      SKIP("token with wrong server tag is rejected", "Server does not require authorization on PUT /upload");
      if (wrongServerRes.status === 200 || wrongServerRes.status === 201) TRACK_UPLOAD(blob.sha256, keyPair);
    }

    // Test 3: Several server tags where only one names this server. The spec
    // says "at least one" — a server that only reads the first tag, or demands
    // that every tag match, wrongly rejects this token.
    const multiBlob = await generateTestImage(baseUrl);
    const multiServerAuth = buildAuthEvent(keyPair, {
      t: "upload",
      x: [multiBlob.sha256],
      server: ["not-this-server.example", serverDomain, "also-not-this-server.example"],
    });
    const multiRes = await apiRequest("PUT", "/upload", {
      baseUrl,
      body: multiBlob.data,
      headers: {
        Authorization: authHeader(multiServerAuth),
        "Content-Type": "image/png",
        "X-SHA-256": multiBlob.sha256,
      },
    });
    if (multiRes.status === 200 || multiRes.status === 201) {
      TRACK_UPLOAD(multiBlob.sha256, keyPair);
    }
    MUST(STATUS(multiRes, [200, 201], "token with several server tags, one matching, is accepted"));

    // Test 4: No server tag at all. The rule is conditional on "one or more
    // server tags" being present — an unscoped token is valid on any server.
    const unscopedBlob = await generateTestImage(baseUrl);
    const unscopedAuth = buildAuthEvent(keyPair, {
      t: "upload",
      x: [unscopedBlob.sha256],
    });
    const unscopedRes = await apiRequest("PUT", "/upload", {
      baseUrl,
      body: unscopedBlob.data,
      headers: {
        Authorization: authHeader(unscopedAuth),
        "Content-Type": "image/png",
        "X-SHA-256": unscopedBlob.sha256,
      },
    });
    if (unscopedRes.status === 200 || unscopedRes.status === 201) {
      TRACK_UPLOAD(unscopedBlob.sha256, keyPair);
    }
    MUST(STATUS(unscopedRes, [200, 201], "token with no server tag is accepted"));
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
