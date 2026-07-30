import {
  BudTest,
  MUST,
  SHOULD,
  MAY,
  SKIP,
  PUT,
  PUT_WITH_AUTH,
  STATUS,
  DESCRIPTOR,
  IS_ARRAY,
  DEFINED,
  EQUALS,
  GREATER_THAN,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
  NOT_IMPLEMENTED_STATUS,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { apiRequest } from "./helpers/http.ts";

export const budId = "BUD-08";
export const mandatory = false;
export const description = "Nostr File Metadata Tags";

export const { run } = BudTest("BUD-08", false)
  .implemented({
    name: "PUT /upload endpoint exists",
    check: async (baseUrl) => {
      const keyPair = generateKeyPair();
      const auth = buildAuthEvent(keyPair, { t: "upload", x: ["a".repeat(64)], server: baseUrl });
      const res = await apiRequest("PUT", "/upload", {
        baseUrl,
        body: "",
        headers: { Authorization: authHeader(auth), "Content-Type": "application/octet-stream" },
      });
      return !NOT_IMPLEMENTED_STATUS.includes(res.status);
    },
  })

  // ── Upload returns nip94 field ─────────────────────────────────────────
  // Spec: "Servers MAY return an additional nip94 field in the blob descriptor"
  // Spec: "The nip94 field should contain a JSON array with KV pairs"
  .section("Upload returns nip94", async ({
    baseUrl, MUST, SHOULD, MAY, PUT_WITH_AUTH, STATUS, DESCRIPTOR,
    IS_ARRAY, DEFINED, EQUALS, GREATER_THAN, TRACK_UPLOAD, AUTH_REQUIRED,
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
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes, "response is a valid Blob Descriptor");
    if (!MUST(descCheck) || !descCheck.descriptor) return;

    // nip94 is optional
    MAY(DEFINED(descCheck.descriptor.nip94, "nip94 field is present"), {
      featureDetected: descCheck.descriptor.nip94 !== undefined,
    });

    if (descCheck.descriptor.nip94) {
      // 08.md: "The `nip94` field **should** contain a JSON array with KV pairs" — SHOULD.
      SHOULD(IS_ARRAY(descCheck.descriptor.nip94, "nip94 is a JSON array"));

      // Each entry should be an array with length >= 2
      for (let i = 0; i < descCheck.descriptor.nip94.length; i++) {
        const tag = descCheck.descriptor.nip94[i];
        SHOULD(IS_ARRAY(tag, `nip94 entry ${i} is an array`));
        if (Array.isArray(tag)) {
          SHOULD(GREATER_THAN(tag.length, 1, `nip94 entry ${i} has length >= 2`));
          SHOULD(EQUALS(typeof tag[0], "string", `nip94 entry ${i} key is a string`));
        }
      }
    }
  })

  // ── nip94 tag values ───────────────────────────────────────────────────
  // Spec: NIP-94 tags include url, m, x, size, magnet, i
  .section("nip94 tag values", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, STATUS, DESCRIPTOR,
    DEFINED, EQUALS, TRACK_UPLOAD, AUTH_REQUIRED,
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
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const descCheck = DESCRIPTOR(uploadRes, "response is a valid Blob Descriptor");
    if (!MUST(descCheck) || !descCheck.descriptor) return;

    if (!descCheck.descriptor.nip94 || !Array.isArray(descCheck.descriptor.nip94)) return;

    // url tag
    const urlTag = descCheck.descriptor.nip94.find((t) => Array.isArray(t) && t[0] === "url" && t.length >= 2);
    if (urlTag) {
      // Not a spec requirement — a server may legitimately return a nip94 url with a
      // file extension, or a different valid mirror URL. Informational only.
      SHOULD(EQUALS(urlTag[1], descCheck.descriptor.url, "nip94 url tag matches descriptor url"));
    }

    // x tag
    const xTag = descCheck.descriptor.nip94.find((t) => Array.isArray(t) && t[0] === "x" && t.length >= 2);
    if (xTag) {
      MUST(EQUALS(xTag[1], descCheck.descriptor.sha256, "nip94 x tag matches descriptor sha256"));
    }

    // m tag (MIME type)
    const mTag = descCheck.descriptor.nip94.find((t) => Array.isArray(t) && t[0] === "m" && t.length >= 2);
    if (mTag) {
      SHOULD(EQUALS(mTag[1], descCheck.descriptor.type, "nip94 m tag matches descriptor type"));
    }
  })

  // ── Mirror returns nip94 ───────────────────────────────────────────────
  // Spec: "Servers MAY return an additional nip94 field from the /mirror endpoints"
  .section("Mirror returns nip94", async ({
    baseUrl, MUST, SHOULD, MAY, SKIP, PUT_WITH_AUTH, PUT, STATUS,
    DESCRIPTOR, IS_ARRAY, DEFINED, TRACK_UPLOAD, AUTH_REQUIRED,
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
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    const uploadDesc = DESCRIPTOR(uploadRes);
    if (!uploadDesc.descriptor) return;

    // Mirror the blob
    const mirrorAuth = buildAuthEvent(keyPair, { t: "upload", x: [blob.sha256], server: baseUrl });
    const mirrorRes = await PUT("/mirror", {
      baseUrl,
      body: JSON.stringify({ url: uploadDesc.descriptor.url }),
      headers: { Authorization: authHeader(mirrorAuth), "Content-Type": "application/json" },
    });

    // /mirror is optional (BUD-04); BUD-08 only says servers MAY return nip94 from it.
    if (NOT_IMPLEMENTED_STATUS.includes(mirrorRes.status)) {
      SKIP("mirror succeeds", "Server does not implement PUT /mirror (BUD-04)");
      return;
    }
    if (!MUST(STATUS(mirrorRes, [200, 201], "mirror succeeds"))) return;

    const mirrorDesc = DESCRIPTOR(mirrorRes, "mirror response is a valid Blob Descriptor");
    if (!MUST(mirrorDesc) || !mirrorDesc.descriptor) return;

    MAY(DEFINED(mirrorDesc.descriptor.nip94, "mirror nip94 field is present"), {
      featureDetected: mirrorDesc.descriptor.nip94 !== undefined,
    });

    if (mirrorDesc.descriptor.nip94) {
      MUST(IS_ARRAY(mirrorDesc.descriptor.nip94, "mirror nip94 is a JSON array"));
    }
  })

  .build();
