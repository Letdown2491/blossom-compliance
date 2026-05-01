import {
  BudTest,
  MUST,
  SHOULD,
  PUT,
  PUT_WITH_AUTH,
  STATUS,
  STATUS_ERROR,
  ONE_OF,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { apiRequest } from "./helpers/http.ts";
import { finalizeEvent, type EventTemplate } from "nostr-tools";

export const budId = "BUD-09";
export const mandatory = false;
export const description = "Blob Report";

function buildReportEvent(
  kp: ReturnType<typeof generateKeyPair>,
  blobHashes: string[],
  reportType = "other",
  content = "Compliance test report",
) {
  const now = Math.floor(Date.now() / 1000);
  const template: EventTemplate = {
    kind: 1984,
    created_at: now,
    tags: blobHashes.map((h) => ["x", h, reportType]),
    content,
  };
  return finalizeEvent(template, kp.sk);
}

export const { run } = BudTest("BUD-09", false)
  .implemented({
    name: "PUT /report endpoint exists",
    check: async (baseUrl) => {
      const keyPair = generateKeyPair();
      const fakeHash = "a".repeat(64);
      const reportEvent = buildReportEvent(keyPair, [fakeHash]);
      const auth = buildAuthEvent(keyPair, { t: "report", x: [fakeHash], server: baseUrl });
      const res = await apiRequest("PUT", "/report", {
        baseUrl,
        body: JSON.stringify(reportEvent),
        headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
      });
      return res.status !== 404 && res.status !== 501;
    },
  })

  // ── PUT /report single blob ────────────────────────────────────────────
  // Spec: "The request body MUST be a signed NIP-56 report event with one or
  //        more x tags containing the hashes of the blobs being reported"
  // Spec: "Server MUST respond with a success code or a code in the 4xx/5xx range"
  .section("PUT /report single blob", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, STATUS, ONE_OF,
    TRACK_UPLOAD, AUTH_REQUIRED,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Upload a blob first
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
    if (!MUST(STATUS(uploadRes, [200, 201], "upload succeeds for report test"))) return;
    if (uploadRes.authRequired) AUTH_REQUIRED();

    // Report the blob
    const reportEvent = buildReportEvent(keyPair, [blob.sha256]);
    const auth = buildAuthEvent(keyPair, { t: "report", x: [blob.sha256], server: baseUrl });
    const reportRes = await apiRequest("PUT", "/report", {
      baseUrl,
      body: JSON.stringify(reportEvent),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    // Spec: "MUST respond with a success code or a code in the 4xx/5xx range"
    MUST(ONE_OF(reportRes.status, [200, 201, 204, 400, 401, 403, 500], "PUT /report returns success or error code"));
    if (reportRes.status < 400) {
      SHOULD(STATUS(reportRes, [200, 201, 204], "PUT /report returns success code for valid report"));
    }
  })

  // ── PUT /report multiple x tags ────────────────────────────────────────
  // Spec: "one or more x tags containing the hashes of the blobs being reported"
  .section("PUT /report multiple x tags", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, STATUS, ONE_OF,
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
    if (!MUST(STATUS(upload1, [200, 201], "upload blob 1 succeeds"))) return;
    if (upload1.authRequired) AUTH_REQUIRED();

    const upload2 = await PUT_WITH_AUTH("/upload", {
      baseUrl, body: blob2.data, headers: { "Content-Type": "image/png" },
      keyPair, t: "upload", x: [blob2.sha256], sha256: blob2.sha256,
    });
    TRACK_UPLOAD(blob2.sha256, keyPair);
    if (!MUST(STATUS(upload2, [200, 201], "upload blob 2 succeeds"))) return;
    if (upload2.authRequired) AUTH_REQUIRED();

    // Report both blobs in a single event
    const reportEvent = buildReportEvent(keyPair, [blob1.sha256, blob2.sha256]);
    const auth = buildAuthEvent(keyPair, { t: "report", x: [blob1.sha256, blob2.sha256], server: baseUrl });
    const reportRes = await apiRequest("PUT", "/report", {
      baseUrl,
      body: JSON.stringify(reportEvent),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    MUST(ONE_OF(reportRes.status, [200, 201, 204, 400, 401, 403, 500], "PUT /report with multiple x tags returns valid code"));
    if (reportRes.status < 400) {
      SHOULD(STATUS(reportRes, [200, 201, 204], "PUT /report with multiple x tags returns success code"));
    }
  })

  // ── PUT /report with e and p tags ──────────────────────────────────────
  // Spec: "The clients can include e or p tags to point to the event or the
  //        profile that contains this media"
  .section("PUT /report with e/p tags", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, STATUS, ONE_OF,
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

    // Build report with e and p tags
    const now = Math.floor(Date.now() / 1000);
    const template: EventTemplate = {
      kind: 1984,
      created_at: now,
      tags: [
        ["x", blob.sha256, "other"],
        ["e", "6".repeat(64)],
        ["p", "7".repeat(64)],
      ],
      content: "Report with event and pubkey tags",
    };
    const reportEvent = finalizeEvent(template, keyPair.sk);
    const auth = buildAuthEvent(keyPair, { t: "report", x: [blob.sha256], server: baseUrl });
    const reportRes = await apiRequest("PUT", "/report", {
      baseUrl,
      body: JSON.stringify(reportEvent),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    MUST(ONE_OF(reportRes.status, [200, 201, 204, 400, 401, 403, 500], "PUT /report with e/p tags returns valid code"));
    if (reportRes.status < 400) {
      SHOULD(STATUS(reportRes, [200, 201, 204], "PUT /report with e/p tags returns success code"));
    }
  })

  // ── PUT /report invalid blob hash ──────────────────────────────────────
  .section("PUT /report invalid blob hash", async ({
    baseUrl, MUST, SHOULD, STATUS, STATUS_ERROR,
  }) => {
    const keyPair = generateKeyPair();
    const fakeHash = "b".repeat(64);
    const reportEvent = buildReportEvent(keyPair, [fakeHash]);
    const auth = buildAuthEvent(keyPair, { t: "report", x: [fakeHash], server: baseUrl });
    const reportRes = await apiRequest("PUT", "/report", {
      baseUrl,
      body: JSON.stringify(reportEvent),
      headers: { Authorization: authHeader(auth), "Content-Type": "application/json" },
    });

    // Server should reject reports for non-existent blobs
    MUST(STATUS_ERROR(reportRes, "PUT /report with non-existent blob returns error status"));
  })

  .build();
