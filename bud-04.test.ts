import {
  BudTest,
  MUST,
  SHOULD,
  MAY,
  PUT,
  PUT_WITH_AUTH,
  STATUS,
  DESCRIPTOR,
  DESCRIPTOR_HASH,
  DEFINED,
  EQUALS,
  ONE_OF,
  GREATER_THAN,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
  UPLOAD_SUCCESS,
  NOT_IMPLEMENTED_STATUS,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { apiRequest } from "./helpers/http.ts";

export const budId = "BUD-04";
export const mandatory = false;
export const description = "Blob Mirror";

export const { run } = BudTest("BUD-04", false)

  // ── PUT /mirror endpoint exists ───────────────────────────────────────
  // Spec: "A server MAY expose a PUT /mirror endpoint"
  .implemented({
    name: "PUT /mirror endpoint exists",
    check: async (baseUrl) => {
      const keyPair = generateKeyPair();
      const auth = buildAuthEvent(keyPair, { t: "upload", x: ["a".repeat(64)], server: baseUrl });
      const res = await apiRequest("PUT", "/mirror", {
        baseUrl,
        body: JSON.stringify({ url: "https://example.com/test" }),
        headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
      });
      // If we get 400/401/402/403/502, the endpoint exists
      // If we get 404/501, it's not implemented
      return !NOT_IMPLEMENTED_STATUS.includes(res.status);
    },
  })

  // ── Upload blob for mirror tests ───────────────────────────────────────
  .section("Setup: upload blob for mirror tests", async ({
    baseUrl,
    MUST,
    PUT_WITH_AUTH,
    STATUS,
    DESCRIPTOR,
    TRACK_UPLOAD,
    AUTH_REQUIRED,
  }) => {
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
    if (MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload blob for mirror tests"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();

      const descCheck = DESCRIPTOR(uploadRes, "returns Blob Descriptor");
      if (MUST(descCheck) && descCheck.descriptor) {
        // Store for use in subsequent tests (we'll need to pass this somehow)
        // For now, we'll re-upload in each section for isolation
      }
    }
  })

  // ── PUT /mirror accepts URL in request body ────────────────────────────
  // Spec: "Clients MUST pass the URL of the remote blob as a stringified JSON object"
  .section("PUT /mirror accepts URL", async ({
    baseUrl,
    MUST,
    SHOULD,
    PUT_WITH_AUTH,
    PUT,
    STATUS,
    DESCRIPTOR,
    DESCRIPTOR_HASH,
    DEFINED,
    TRACK_UPLOAD,
    AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // First upload to get a URL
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
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload blob for mirror test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes);
    if (!descCheck.descriptor) return;
    const uploadedUrl = descCheck.descriptor.url;

    // Mirror the blob
    const auth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });
    const mirrorRes = await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({ url: uploadedUrl }),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    // 04.md permits only 200/201 for /mirror — 202 is not in the spec's status table
    // (UPLOAD_SUCCESS includes 202 and applies to PUT /upload, not /mirror).
    if (MUST(STATUS(mirrorRes, [200, 201], "mirror accepts URL in request body"))) {
      SHOULD(DESCRIPTOR(mirrorRes, "mirror returns Blob Descriptor"));
    }
  })

  // ── Mirror returns valid Blob Descriptor ───────────────────────────────
  // Spec: "MUST respond with 200/201 and a Blob Descriptor"
  .section("Mirror returns Blob Descriptor", async ({
    baseUrl,
    MUST,
    SHOULD,
    PUT_WITH_AUTH,
    PUT,
    STATUS,
    DESCRIPTOR,
    DESCRIPTOR_HASH,
    DEFINED,
    EQUALS,
    GREATER_THAN,
    TRACK_UPLOAD,
    AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload first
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
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload for descriptor test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes);
    if (!descCheck.descriptor) return;
    const uploadedUrl = descCheck.descriptor.url;

    // Mirror
    const auth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });
    const mirrorRes = await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({ url: uploadedUrl }),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    if (!MUST(STATUS(mirrorRes, [200, 201], "mirror succeeds"))) return;

    const mirrorDescCheck = DESCRIPTOR(mirrorRes, "mirror returns valid Blob Descriptor");
    if (!MUST(mirrorDescCheck)) return;
    const mirrorDesc = mirrorDescCheck.descriptor!;

    // Verify descriptor fields
    MUST(DESCRIPTOR_HASH(mirrorDesc, blob.sha256, "mirror descriptor sha256 matches blob"));
    MUST(DEFINED(mirrorDesc.url, "mirror descriptor has url field"));
    MUST(GREATER_THAN(mirrorDesc.size, 0, "mirror descriptor size > 0"));
    MUST(DEFINED(mirrorDesc.type, "mirror descriptor has type field"));
    MUST(GREATER_THAN(mirrorDesc.uploaded, 0, "mirror descriptor uploaded > 0"));
  })

  // ── New mirror returns 201 Created ─────────────────────────────────────
  // Spec: "If the blob was newly mirrored, MUST respond with 201 Created"
  .section("New mirror returns 201 Created", async ({
    baseUrl,
    MUST,
    PUT_WITH_AUTH,
    PUT,
    STATUS,
    DESCRIPTOR,
    TRACK_UPLOAD,
    AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload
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
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload for 201 test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes);
    if (!descCheck.descriptor) return;

    // Mirror (should be 201 for new, or 200 if already exists)
    const auth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });
    const mirrorRes = await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({ url: descCheck.descriptor.url }),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    // Accept 200 or 201 (might already exist from another test)
    if (MUST(STATUS(mirrorRes, [200, 201], "new mirror returns 200 or 201"))) {
      MUST(DESCRIPTOR(mirrorRes, "returns Blob Descriptor"));
    }
  })

  // ── Existing mirror returns 200 OK ─────────────────────────────────────
  // Spec: "If the blob already exists, MUST respond with 200 OK"
  .section("Existing mirror returns 200 OK", async ({
    baseUrl,
    MUST,
    PUT_WITH_AUTH,
    PUT,
    STATUS,
    DESCRIPTOR,
    TRACK_UPLOAD,
    AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload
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
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload for duplicate test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes);
    if (!descCheck.descriptor) return;

    const auth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });

    // First mirror
    await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({ url: descCheck.descriptor.url }),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    // Second mirror (should return 200)
    const mirrorRes = await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({ url: descCheck.descriptor.url }),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    if (MUST(STATUS(mirrorRes, 200, "duplicate mirror returns 200 OK"))) {
      MUST(DESCRIPTOR(mirrorRes, "duplicate mirror returns Blob Descriptor"));
    }
  })

  // ── Malformed request body returns 400 ────────────────────────────────
  // Spec: "400 Bad Request - The request body is malformed or the url is invalid"
  .section("Malformed request returns 400", async ({
    baseUrl,
    MUST,
    PUT,
    STATUS,
  }) => {
    const keyPair = generateKeyPair();
    const auth = buildAuthEvent(keyPair, { t: "upload", x: ["a".repeat(64)], server: baseUrl });

    const res = await PUT("/mirror", {
      baseUrl,
      body: "not json",
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    // 04.md:35 "Servers SHOULD use the following status codes" — SHOULD, not MUST.
    SHOULD(STATUS(res, 400, "malformed request body returns 400 Bad Request"));
  })

  // ── Missing url returns 400 ────────────────────────────────────────────
  // Spec: "400 Bad Request - The request body is malformed or the url is invalid"
  .section("Missing url returns 400", async ({
    baseUrl,
    SHOULD,
    PUT,
    STATUS,
  }) => {
    const keyPair = generateKeyPair();
    const auth = buildAuthEvent(keyPair, { t: "upload", x: ["a".repeat(64)], server: baseUrl });

    const res = await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({}),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    SHOULD(STATUS(res, 400, "missing url in body returns 400 Bad Request"));
  })

  // ── Unreachable URL returns 502 ────────────────────────────────────────
  // Spec: "502 Bad Gateway - The server could not fetch the blob from the origin URL"
  .section("Unreachable URL returns 502", async ({
    baseUrl,
    SHOULD,
    PUT,
    ONE_OF,
  }) => {
    const keyPair = generateKeyPair();
    const fakeHash = "c".repeat(64);
    const auth = buildAuthEvent(keyPair, { t: "upload", x: [fakeHash], server: baseUrl });

    const res = await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({ url: "https://nonexistent.invalid.domain.fake/" + fakeHash }),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    // A server that rejects the URL at validation time with 400 ("the url is invalid")
    // is equally spec-compliant, and the whole table is SHOULD-level.
    SHOULD(ONE_OF(res.status, [502, 400], "unreachable URL returns 502 Bad Gateway (or 400 if rejected at validation)"));
  })

  // ── Hash mismatch returns 409 Conflict ─────────────────────────────────
  // Spec: "409 Conflict - The mirrored blob hash does not match the authorized x tag"
  // Note: Server may return 401 if auth validation fails before hash check
  .section("Hash mismatch returns 409", async ({
    baseUrl,
    MUST,
    SHOULD,
    ONE_OF,
    PUT_WITH_AUTH,
    PUT,
    STATUS,
    DESCRIPTOR,
    TRACK_UPLOAD,
    AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload a blob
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
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload for hash mismatch test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes);
    if (!descCheck.descriptor) return;

    // Try to mirror with wrong hash in auth
    const wrongHash = "0".repeat(64);
    const auth = buildAuthEvent(keyPair, { t: "upload", x: [wrongHash], server: baseUrl });

    const mirrorRes = await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({ url: descCheck.descriptor.url }),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    // 409 is in the SHOULD table, and hash-vs-x-tag verification only applies when the
    // server requires authorization at all ("Servers MAY require authorization when
    // mirroring"). A server that mirrors without auth checks is compliant.
    SHOULD(ONE_OF(mirrorRes.status, [401, 403, 409], "hash mismatch returns 409 Conflict or 401/403"));
  })

  .build();
