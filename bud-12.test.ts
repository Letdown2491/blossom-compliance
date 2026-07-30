import {
  BudTest,
  MUST,
  SHOULD,
  GET,
  PUT_WITH_AUTH,
  DELETE,
  DELETE_WITH_AUTH,
  STATUS,
  DESCRIPTOR_FIELDS,
  EQUALS,
  GREATER_THAN,
  IS_ARRAY,
  DEFINED,
  ONE_OF,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { apiRequest } from "./helpers/http.ts";
import type { BlobDescriptor } from "./helpers/bud-spec.ts";

export const budId = "BUD-12";
export const mandatory = false;
export const description = "Blob Management";

export const { run } = BudTest("BUD-12", false)
  .implemented({
    name: "Blob management endpoints exist",
    check: async (baseUrl) => {
      const keyPair = generateKeyPair();
      // 12.md: GET /list is "optional and unrecommended", but "Servers MUST accept
      // DELETE requests to the /<sha256> endpoint". Gating the whole BUD on /list
      // meant a server implementing DELETE-without-/list skipped all DELETE tests.
      // Treat the BUD as implemented if EITHER endpoint is present.
      const listAuth = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
      const listRes = await apiRequest("GET", `/list/${keyPair.pk}`, {
        baseUrl,
        headers: { Authorization: authHeader(listAuth) },
      });
      if (listRes.status !== 404) return true;

      const fakeHash = "a".repeat(64);
      const delAuth = buildAuthEvent(keyPair, { t: "delete", x: [fakeHash], server: baseUrl });
      const delRes = await apiRequest("DELETE", `/${fakeHash}`, {
        baseUrl,
        headers: { Authorization: authHeader(delAuth) },
      });
      // 404 here means "blob absent", which still indicates a routed DELETE endpoint;
      // only 405/501 indicate the method genuinely isn't implemented.
      return delRes.status !== 405 && delRes.status !== 501;
    },
  })

  // ── GET /list/<pubkey> returns array ───────────────────────────────────
  // Spec: "The /list/<pubkey> endpoint MUST return a JSON array of Blob Descriptor objects"
  .section("GET /list/<pubkey> returns array", async ({
    baseUrl, MUST, GET, STATUS, IS_ARRAY,
  }) => {
    const keyPair = generateKeyPair();
    const listAuth = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
    const res = await apiRequest("GET", `/list/${keyPair.pk}`, {
      baseUrl,
      headers: { Authorization: authHeader(listAuth) },
    });

    MUST(STATUS(res, 200, "GET /list/<pubkey> returns 200"));
    const body = res.json();
    MUST(IS_ARRAY(body, "GET /list/<pubkey> returns JSON array"));
  })

  // ── GET /list descriptor fields ────────────────────────────────────────
  // Spec: Descriptors must have url, sha256, size, type, uploaded
  .section("GET /list descriptor fields", async ({
    baseUrl, MUST, PUT_WITH_AUTH, STATUS, DESCRIPTOR_FIELDS,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload a blob so the list has at least one entry
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob.sha256], sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    // Fetch list
    const listAuth = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
    const listRes = await apiRequest("GET", `/list/${keyPair.pk}`, {
      baseUrl,
      headers: { Authorization: authHeader(listAuth) },
    });

    if (!MUST(STATUS(listRes, 200, "GET /list returns 200"))) return;
    const list = listRes.json() as BlobDescriptor[];

    if (list.length > 0) {
      MUST(DESCRIPTOR_FIELDS(list[0], "list descriptor has url, sha256, size, type, uploaded"));
    }
  })

  // ── GET /list pagination ───────────────────────────────────────────────
  // Spec: "MUST support cursor and limit query parameters for cursor based pagination"
  // Spec: "The cursor parameter MUST be the sha256 hash of the last blob in the
  //        previous page. The returned array MUST NOT include the blob at the cursor"
  // Spec: "sorted by the uploaded date in descending order"
  .section("GET /list pagination", async ({
    baseUrl, MUST, PUT_WITH_AUTH, STATUS, EQUALS, GREATER_THAN,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload a blob
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob.sha256], sha256: blob.sha256,
    });
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    // Fetch with limit=1
    const listAuth = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
    const limitRes = await apiRequest("GET", `/list/${keyPair.pk}?limit=1`, {
      baseUrl,
      headers: { Authorization: authHeader(listAuth) },
    });

    if (!MUST(STATUS(limitRes, 200, "GET /list?limit=1 returns 200"))) return;
    const limitList = limitRes.json() as BlobDescriptor[];

    // limit=1 should return at most 1 result
    if (limitList.length > 1) {
      MUST(EQUALS(limitList.length <= 1, true, "limit=1 returns at most 1 result"));
    }

    // Test cursor pagination
    if (limitList.length > 0) {
      const cursor = limitList[0].sha256;
      const cursorAuth = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
      const cursorRes = await apiRequest("GET", `/list/${keyPair.pk}?cursor=${cursor}&limit=1`, {
        baseUrl,
        headers: { Authorization: authHeader(cursorAuth) },
      });

      if (MUST(STATUS(cursorRes, 200, "cursor pagination returns 200"))) {
        const cursorList = cursorRes.json() as BlobDescriptor[];
        // Cursor entry MUST NOT be included in results
        MUST(EQUALS(cursorList.some((d) => d.sha256 === cursor), false, "cursor excludes previous entry"));
      }
    }

    // Verify descending order by uploaded date
    const listAuth2 = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
    const allRes = await apiRequest("GET", `/list/${keyPair.pk}`, {
      baseUrl,
      headers: { Authorization: authHeader(listAuth2) },
    });
    if (MUST(STATUS(allRes, 200, "GET /list returns 200"))) {
      const allList = allRes.json() as BlobDescriptor[];
      for (let i = 1; i < allList.length; i++) {
        MUST(GREATER_THAN(allList[i - 1].uploaded, allList[i].uploaded - 1, `entry ${i - 1} uploaded >= entry ${i} uploaded`));
      }
    }
  })

  // ── GET /list malformed query params ───────────────────────────────────
  // Spec: "400 Bad Request - The query parameters are malformed"
  .section("GET /list malformed params", async ({
    baseUrl, MUST, STATUS,
  }) => {
    const keyPair = generateKeyPair();
    const listAuth = buildAuthEvent(keyPair, { t: "list", server: baseUrl });
    const res = await apiRequest("GET", `/list/${keyPair.pk}?limit=abc`, {
      baseUrl,
      headers: { Authorization: authHeader(listAuth) },
    });
    // 12.md:25 "Servers SHOULD use the following status codes" — SHOULD, not MUST.
    SHOULD(STATUS(res, 400, "malformed limit param returns 400"));
  })

  // ── DELETE /<sha256> success ───────────────────────────────────────────
  // Spec: "200 OK or 204 No Content"
  .section("DELETE /<sha256> success", async ({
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

    // Delete the blob
    const deleteAuth = buildAuthEvent(keyPair, { t: "delete", x: [blob.sha256], server: baseUrl });
    const deleteRes = await apiRequest("DELETE", `/${blob.sha256}`, {
      baseUrl,
      headers: { Authorization: authHeader(deleteAuth) },
    });
    MUST(ONE_OF(deleteRes.status, [200, 204], "DELETE returns 200 or 204 on success"));

    // Verify blob is gone
    const getAuth = buildAuthEvent(keyPair, { t: "get", x: [blob.sha256], server: baseUrl });
    const getRes = await apiRequest("GET", `/${blob.sha256}`, {
      baseUrl,
      headers: { Authorization: authHeader(getAuth) },
    });
    MUST(STATUS(getRes, 404, "deleted blob returns 404 on GET"));
  })

  // ── DELETE /<sha256> not found ─────────────────────────────────────────
  // Spec: "404 Not Found - The blob does not exist or is not available"
  .section("DELETE /<sha256> not found", async ({
    baseUrl, MUST, STATUS,
  }) => {
    const keyPair = generateKeyPair();
    const fakeHash = "d".repeat(64);
    const deleteAuth = buildAuthEvent(keyPair, { t: "delete", x: [fakeHash], server: baseUrl });
    const res = await apiRequest("DELETE", `/${fakeHash}`, {
      baseUrl,
      headers: { Authorization: authHeader(deleteAuth) },
    });
    // SHOULD table (12.md:45); an idempotent 200/204 is a defensible implementation.
    SHOULD(ONE_OF(res.status, [404, 200, 204], "DELETE non-existent blob returns 404"));
  })

  // ── DELETE without auth ────────────────────────────────────────────────
  // Spec: "401 Unauthorized - Authorization is required and missing or invalid"
  .section("DELETE without auth", async ({
    baseUrl, MUST, PUT_WITH_AUTH, DELETE, STATUS,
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

    const noAuthRes = await DELETE(`/${blob.sha256}`, { baseUrl });
    // Requiring authorization is a MAY per BUD-11, and 401 is in a SHOULD table here.
    SHOULD(STATUS(noAuthRes, 401, "DELETE without auth returns 401"));
  })

  // ── DELETE with wrong x tag ────────────────────────────────────────────
  // Spec: "If the endpoint requires x tags, the server MUST verify that at
  //        least one x tag matches the blob hash"
  .section("DELETE with wrong x tag", async ({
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

    const wrongHash = "e".repeat(64);
    const wrongAuth = buildAuthEvent(keyPair, { t: "delete", x: [wrongHash], server: baseUrl });
    const res = await apiRequest("DELETE", `/${blob.sha256}`, {
      baseUrl,
      headers: { Authorization: authHeader(wrongAuth) },
    });
    // Include 400: bud-11 accepts 400 for invalid tokens, so accept it here too.
    MUST(ONE_OF(res.status, [400, 401, 403], "DELETE with wrong x tag returns 400/401/403"));
  })

  // ── Multiple x tags don't delete multiple blobs ────────────────────────
  // Spec: "Multiple x tags in the authorization token MUST NOT be interpreted
  //        as the user requesting to delete multiple blobs"
  .section("Multiple x tags don't delete multiple blobs", async ({
    baseUrl, MUST, PUT_WITH_AUTH, STATUS, ONE_OF,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob1 = await generateTestImage(baseUrl);
    const blob2 = await generateTestImage(baseUrl);

    // Upload two blobs
    const upload1 = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob1.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob1.sha256], sha256: blob1.sha256,
    });
    TRACK_UPLOAD(blob1.sha256, keyPair);
    if (!MUST(STATUS(upload1, [200, 201], "upload blob1 succeeds"))) return;

    const upload2 = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob2.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob2.sha256], sha256: blob2.sha256,
    });
    TRACK_UPLOAD(blob2.sha256, keyPair);
    if (!MUST(STATUS(upload2, [200, 201], "upload blob2 succeeds"))) return;

    // Delete blob1 with auth that has x tags for both blobs
    const deleteAuth = buildAuthEvent(keyPair, { t: "delete", x: [blob1.sha256, blob2.sha256], server: baseUrl });
    const deleteRes = await apiRequest("DELETE", `/${blob1.sha256}`, {
      baseUrl,
      headers: { Authorization: authHeader(deleteAuth) },
    });
    MUST(ONE_OF(deleteRes.status, [200, 204], "DELETE blob1 with multi-x auth succeeds"));

    // blob2 must still exist
    const getAuth = buildAuthEvent(keyPair, { t: "get", x: [blob2.sha256], server: baseUrl });
    const getRes = await apiRequest("GET", `/${blob2.sha256}`, {
      baseUrl,
      headers: { Authorization: authHeader(getAuth) },
    });
    MUST(STATUS(getRes, 200, "blob2 still exists after deleting blob1"));
  })

  .build();
