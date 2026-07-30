import {
  BudTest,
  MUST,
  SHOULD,
  MAY,
  GET,
  PUT,
  PUT_WITH_AUTH,
  STATUS,
  HEADER,
  HEADER_DEFINED,
  EQUALS,
  DEFINED,
  GREATER_THAN,
  GREATER_THAN_OR_EQUAL,
  CONTAINS,
  MATCHES,
  ONE_OF,
  HASH_MATCHES,
  DESCRIPTOR,
  DESCRIPTOR_FIELDS,
  DESCRIPTOR_HASH,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
  UPLOAD_SUCCESS,
  NOT_IMPLEMENTED_STATUS,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { sha256Hex } from "./helpers/crypto.ts";
import { apiRequest } from "./helpers/http.ts";

export const budId = "BUD-02";
export const mandatory = false;
export const description = "Blob Upload";

export const { run } = BudTest("BUD-02", false)

  // ── PUT /upload endpoint exists ───────────────────────────────────────
  // Spec: "Defines the PUT /upload endpoint"
  .implemented({
    name: "PUT /upload endpoint exists",
    check: async (baseUrl) => {
      const blob = await generateTestImage(baseUrl);
      const res = await apiRequest("PUT", "/upload", {
        baseUrl,
        body: blob.data,
        headers: { "Content-Type": "image/png", "X-SHA-256": blob.sha256 },
      });
      // If we get 401/402/403, the endpoint exists but needs auth
      // If we get 200/201, it works
      // If we get 404/501, it's not implemented
      return !NOT_IMPLEMENTED_STATUS.includes(res.status);
    },
  })

  // ── Blob Descriptor structure ─────────────────────────────────────────
  // Spec: "A blob descriptor is a JSON object containing url, sha256, size, type, and uploaded fields"
  .section("Blob Descriptor", async ({
    baseUrl,
    MUST,
    SHOULD,
    PUT_WITH_AUTH,
    STATUS,
    DESCRIPTOR,
    DESCRIPTOR_FIELDS,
    DESCRIPTOR_HASH,
    DEFINED,
    EQUALS,
    GREATER_THAN,
    GREATER_THAN_OR_EQUAL,
    CONTAINS,
    MATCHES,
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
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload succeeds for descriptor test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    // MUST return valid Blob Descriptor
    const descCheck = DESCRIPTOR(uploadRes, "response body is a valid Blob Descriptor");
    if (!MUST(descCheck)) return;
    const desc = descCheck.descriptor!;

    // MUST have all required fields
    MUST(DESCRIPTOR_FIELDS(desc, "descriptor has all required fields"));

    // url field
    MUST(DEFINED(desc.url, "descriptor has url field"));
    if (desc.url) {
      // Spec: "Servers MUST include a file extension in the URL"
      MUST(MATCHES(desc.url, /\.[a-zA-Z0-9]+$/, "descriptor URL includes file extension"));
      // Spec: "A publicly accessible URL to the GET /<sha256> endpoint"
      MUST(CONTAINS(desc.url, blob.sha256, "descriptor URL contains sha256 hash"));
    }

    // sha256 field - MUST match uploaded blob
    MUST(DESCRIPTOR_HASH(desc, blob.sha256, "descriptor sha256 matches uploaded blob"));

    // size field - MUST be positive
    MUST(GREATER_THAN(desc.size, 0, "descriptor size is greater than 0"));
    // Spec defines `size` as "the size of the blob in bytes" — a mismatch is a hard error.
    MUST(EQUALS(desc.size, blob.size, "descriptor size matches uploaded blob size"));

    // type field - MIME type
    MUST(DEFINED(desc.type, "descriptor has type field"));

    // uploaded field - Unix timestamp
    MUST(GREATER_THAN(desc.uploaded, 0, "descriptor uploaded timestamp is positive"));
    MUST(EQUALS(Number.isInteger(desc.uploaded), true, "descriptor uploaded is an integer"));
    // Should be recent (within last year)
    const oneYearAgo = Math.floor(Date.now() / 1000) - 365 * 24 * 60 * 60;
    SHOULD(GREATER_THAN_OR_EQUAL(desc.uploaded, oneYearAgo, "descriptor uploaded is recent"));
  })

  // ── PUT /upload accepts binary data ────────────────────────────────────
  // Spec: "The PUT /upload endpoint MUST accept binary data in the request body"
  .section("PUT /upload accepts binary data", async ({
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
    if (MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "binary data upload succeeds"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
      MUST(DESCRIPTOR(uploadRes, "upload returns valid Blob Descriptor"));
    }
  })

  // ── Server MUST NOT modify blob ───────────────────────────────────────
  // Spec: "The server MUST NOT modify the blob in any way and MUST compute the sha256 hash
  // over the exact bytes received"
  .section("Server MUST NOT modify blob", async ({
    baseUrl,
    MUST,
    PUT_WITH_AUTH,
    GET,
    STATUS,
    HASH_MATCHES,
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
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload succeeds for integrity test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const getOpts = uploadRes.authRequired
      ? { baseUrl, headers: { Authorization: authHeader(buildAuthEvent(keyPair, { t: "get", x: [blob.sha256], server: baseUrl })) } }
      : { baseUrl };

    const getRes = await GET(`/${blob.sha256}`, getOpts);
    if (MUST(STATUS(getRes, 200, "downloaded blob for integrity check"))) {
      if (getRes.bodyBytes) {
        MUST(await HASH_MATCHES(getRes.bodyBytes, blob.sha256, "downloaded blob hash matches original"));
      }
    }
  })

  // ── New blob returns 201 Created ──────────────────────────────────────
  // Spec: "If the blob was newly stored, the endpoint MUST respond with 201 Created"
  .section("New blob returns 201 Created", async ({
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

    // generateTestImage() embeds a fresh random UID + timestamp, so this blob is
    // guaranteed NOT to already exist — the spec MUST ("If the blob was newly stored,
    // the endpoint MUST respond with 201 Created") is genuinely testable here.
    TRACK_UPLOAD(blob.sha256, keyPair);
    if (MUST(STATUS(uploadRes, 201, "newly stored blob returns 201 Created"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
      MUST(DESCRIPTOR(uploadRes, "response includes Blob Descriptor"));
    }
  })

  // ── Existing blob returns 200 OK ──────────────────────────────────────
  // Spec: "If the blob already exists, the endpoint MUST respond with 200 OK"
  .section("Existing blob returns 200 OK", async ({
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

    // First upload
    const firstRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: blob.data,
      headers: { "Content-Type": "image/png" },
      keyPair,
      t: "upload",
      x: [blob.sha256],
      sha256: blob.sha256,
    });

    TRACK_UPLOAD(blob.sha256, keyPair);
    if (!MUST(STATUS(firstRes, [...UPLOAD_SUCCESS], "first upload succeeds"))) return;
    if (firstRes.authRequired) AUTH_REQUIRED();

    // Second upload of same blob
    const auth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });
    const secondRes = await PUT("/upload", {
      baseUrl,
      body: blob.data,
      headers: {
        Authorization: authHeader(auth),
        "Content-Type": "image/png",
        "X-SHA-256": blob.sha256,
      },
    });

    if (MUST(STATUS(secondRes, 200, "duplicate blob returns 200 OK"))) {
      MUST(DESCRIPTOR(secondRes, "duplicate upload returns Blob Descriptor"));
    }
  })

  // ── Content-Type header (SHOULD) ──────────────────────────────────────
  // Spec: "Clients SHOULD include Content-Type and Content-Length headers"
  .section("Content-Type and Content-Length headers", async ({
    baseUrl,
    SHOULD,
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
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(blob.size),
      },
      keyPair,
      t: "upload",
      x: [blob.sha256],
      sha256: blob.sha256,
    });

    TRACK_UPLOAD(blob.sha256, keyPair);
    if (SHOULD(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload with Content-Type/Content-Length succeeds"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
      SHOULD(DESCRIPTOR(uploadRes, "returns valid Blob Descriptor"));
    }
  })

  // ── X-SHA-256 header (MAY) ────────────────────────────────────────────
  // Spec: "Clients MAY provide an X-SHA-256 header containing the lowercase hex-encoded sha256"
  .section("X-SHA-256 header", async ({
    baseUrl,
    MUST,
    SHOULD,
    PUT_WITH_AUTH,
    STATUS,
    DESCRIPTOR,
    TRACK_UPLOAD,
    AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload with X-SHA-256 header
    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: blob.data,
      headers: {
        "Content-Type": "image/png",
        "X-SHA-256": blob.sha256,
      },
      keyPair,
      t: "upload",
      x: [blob.sha256],
      sha256: blob.sha256,
    });

    TRACK_UPLOAD(blob.sha256, keyPair);
    if (MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload with X-SHA-256 succeeds"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
      SHOULD(DESCRIPTOR(uploadRes, "returns valid Blob Descriptor"));
    }
  })

  // ── X-SHA-256 mismatch returns 409 Conflict ────────────────────────────
  // Spec: "409 Conflict - The provided X-SHA-256 does not match the request body"
  .section("X-SHA-256 mismatch returns 409", async ({
    baseUrl,
    MUST,
    SHOULD,
    ONE_OF,
    PUT,
    STATUS,
    TRACK_UPLOAD,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);
    const wrongHash = "0".repeat(64);

    const auth = buildAuthEvent(keyPair, { t: "upload", x: [wrongHash], server: baseUrl });
    const res = await PUT("/upload", {
      baseUrl,
      body: blob.data,
      headers: {
        Authorization: authHeader(auth),
        "Content-Type": "image/png",
        "X-SHA-256": wrongHash,
      },
    });

    // Spec: "A server MAY use this value to enforce rejection policies", and the 409
    // mapping sits in a SHOULD table — a server that ignores X-SHA-256 and stores the
    // blob under its real hash is compliant. Track it so the blob does not leak.
    SHOULD(ONE_OF(res.status, [409, 400, 401, 403], "X-SHA-256 mismatch returns 409 Conflict"));
    if (res.status >= 200 && res.status < 300) TRACK_UPLOAD(blob.sha256, keyPair);
  })

  // ── Upload without prior HEAD ─────────────────────────────────────────
  // Spec: "Servers MUST handle uploads correctly regardless of whether the client
  // performed a HEAD /upload request first"
  .section("Upload without prior HEAD", async ({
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

    // Direct upload without any HEAD request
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
    if (MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload without prior HEAD succeeds"))) {
      if (uploadRes.authRequired) AUTH_REQUIRED();
      MUST(DESCRIPTOR(uploadRes, "returns valid Blob Descriptor"));
    }
  })

  // ── MIME type fallback ────────────────────────────────────────────────
  // Spec: "type: The MIME type of the blob (falling back to application/octet-stream if unknown)"
  .section("MIME type fallback", async ({
    baseUrl,
    MUST,
    SHOULD,
    PUT_WITH_AUTH,
    GET,
    STATUS,
    DESCRIPTOR,
    HEADER,
    HEADER_DEFINED,
    TRACK_UPLOAD,
    AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    // Create blob with unknown/ambiguous MIME type
    const data = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0xca, 0xfe, 0xba, 0xbe]);
    const hash = await sha256Hex(data);

    const uploadRes = await PUT_WITH_AUTH("/upload", {
      baseUrl,
      body: data,
      headers: { "Content-Type": "application/octet-stream" },
      keyPair,
      t: "upload",
      x: [hash],
      sha256: hash,
    });

    TRACK_UPLOAD(hash, keyPair);
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload with application/octet-stream succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes, "returns Blob Descriptor");
    if (MUST(descCheck) && descCheck.descriptor) {
      MUST(DEFINED(descCheck.descriptor.type, "descriptor has type field for unknown MIME"));
    }

    // Verify GET returns correct Content-Type
    const getOpts = uploadRes.authRequired
      ? { baseUrl, headers: { Authorization: authHeader(buildAuthEvent(keyPair, { t: "get", x: [hash], server: baseUrl })) } }
      : { baseUrl };

    const getRes = await GET(`/${hash}`, getOpts);
    if (MUST(STATUS(getRes, 200, "GET unknown MIME blob succeeds"))) {
      SHOULD(HEADER(getRes, "content-type", HEADER_DEFINED));
    }
  })

  // ── Additional descriptor fields (MAY) ────────────────────────────────
  // Spec: "Servers MAY include additional fields in the descriptor like magnet, infohash, or ipfs"
  .section("Additional descriptor fields (optional)", async ({
    baseUrl,
    MAY,
    PUT_WITH_AUTH,
    STATUS,
    DESCRIPTOR,
    DEFINED,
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
    if (!MUST(STATUS(uploadRes, [...UPLOAD_SUCCESS], "upload for optional fields test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes, "returns Blob Descriptor");
    if (!MUST(descCheck) || !descCheck.descriptor) return;

    const desc = descCheck.descriptor;

    // Check for optional fields - these are MAY, not SHOULD
    MAY(DEFINED((desc as any).magnet, "descriptor may have magnet field"), {
      featureDetected: (desc as any).magnet !== undefined,
    });
    MAY(DEFINED((desc as any).infohash, "descriptor may have infohash field"), {
      featureDetected: (desc as any).infohash !== undefined,
    });
    MAY(DEFINED((desc as any).ipfs, "descriptor may have ipfs field"), {
      featureDetected: (desc as any).ipfs !== undefined,
    });
  })

  // ── X-Reason header (MAY) ─────────────────────────────────────────────
  // Spec: "If included, X-Reason MUST be treated as a human readable diagnostic message only"
  .section("X-Reason header", async ({
    baseUrl,
    MUST,
    PUT,
    STATUS,
    GREATER_THAN,
    TRACK_UPLOAD,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);
    const wrongHash = "0".repeat(64);

    const auth = buildAuthEvent(keyPair, { t: "upload", x: [wrongHash], server: baseUrl });
    const res = await PUT("/upload", {
      baseUrl,
      body: blob.data,
      headers: {
        Authorization: authHeader(auth),
        "Content-Type": "image/png",
        "X-SHA-256": wrongHash,
      },
    });

    // If the server accepted the upload anyway, track the blob so it is cleaned up.
    if (res.status >= 200 && res.status < 300) TRACK_UPLOAD(blob.sha256, keyPair);

    // If X-Reason is present, it should be non-empty
    const xReason = res.headers.get("x-reason");
    if (xReason !== null) {
      MUST(GREATER_THAN(xReason.length, 0, "X-Reason header is non-empty when present"));
    }
  })

  .build();
