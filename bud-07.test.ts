import {
  BudTest,
  MUST,
  SHOULD,
  MAY,
  PUT,
  PUT_WITH_AUTH,
  HEAD,
  STATUS,
  STATUS_ERROR,
  HEADER,
  HEADER_DEFINED,
  GREATER_THAN,
  MATCHES,
  TRACK_UPLOAD,
  AUTH_REQUIRED,
} from "./helpers/bud-spec.ts";
import { generateKeyPair, buildAuthEvent, authHeader } from "./helpers/nostr.ts";
import { generateTestImage } from "./helpers/test-blob.ts";
import { apiRequest } from "./helpers/http.ts";

export const budId = "BUD-07";
export const mandatory = false;
export const description = "Paid Upload and Download";

export const { run } = BudTest("BUD-07", false)

  // ── 402 Payment Required ───────────────────────────────────────────
  // Spec: "endpoints MUST return 402 Payment Required when payment is needed"
  // Spec: "the server MUST include one or more X-{payment_method} header(s)"
  .section("402 Payment Required", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, STATUS, TRACK_UPLOAD, AUTH_REQUIRED,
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

    if (uploadRes.status === 402) {
      // Spec: "MUST include one or more X-{payment_method} header(s)"
      const hasCashu = uploadRes.headers.get("x-cashu") !== null;
      const hasLightning = uploadRes.headers.get("x-lightning") !== null;
      MUST(
        GREATER_THAN(
          (hasCashu ? 1 : 0) + (hasLightning ? 1 : 0),
          0,
          "402 response includes at least one X-{payment_method} header",
        ),
      );
    } else {
      // Server doesn't require payment — upload should succeed
      if (MUST(STATUS(uploadRes, [200, 201], "server does not require payment for upload"))) {
        if (uploadRes.authRequired) AUTH_REQUIRED();
      }
    }
  })

  // ── X-Cashu header ─────────────────────────────────────────────────
  // Spec: "X-Cashu: Payment details adhering to the NUT-24 standard"
  .section("X-Cashu header", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, STATUS, MATCHES, GREATER_THAN,
    TRACK_UPLOAD, AUTH_REQUIRED,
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

    if (uploadRes.status === 402) {
      const cashu = uploadRes.headers.get("x-cashu");
      if (cashu !== null) {
        MUST(GREATER_THAN(cashu.length, 0, "X-Cashu header is non-empty"));
        // NUT-24 tokens are base64-encoded, typically start with "cashu" or "creq"
        SHOULD(MATCHES(cashu, /^[a-zA-Z0-9+/=_-]+$/, "X-Cashu header is valid encoded token"));
      }
    } else {
      if (MUST(STATUS(uploadRes, [200, 201], "server does not require payment"))) {
        if (uploadRes.authRequired) AUTH_REQUIRED();
      }
    }
  })

  // ── X-Lightning header ─────────────────────────────────────────────
  // Spec: "X-Lightning: Payment details adhering to the BOLT-11 standard"
  .section("X-Lightning header", async ({
    baseUrl, MUST, SHOULD, PUT_WITH_AUTH, STATUS, MATCHES, GREATER_THAN,
    TRACK_UPLOAD, AUTH_REQUIRED,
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

    if (uploadRes.status === 402) {
      const lightning = uploadRes.headers.get("x-lightning");
      if (lightning !== null) {
        MUST(GREATER_THAN(lightning.length, 0, "X-Lightning header is non-empty"));
        // BOLT-11 invoices start with "ln" followed by network prefix
        SHOULD(MATCHES(lightning, /^ln[a-z0-9]+/i, "X-Lightning header is BOLT-11 invoice format"));
      }
    } else {
      if (MUST(STATUS(uploadRes, [200, 201], "server does not require payment"))) {
        if (uploadRes.authRequired) AUTH_REQUIRED();
      }
    }
  })

  // ── HEAD endpoints must not be retried with payment ─────────────────
  // Spec: "HEAD endpoints are only used to retrieve blob or server information.
  //        They MUST NOT be retried with payment proof."
  .section("HEAD endpoints and payment", async ({
    baseUrl, MUST, SHOULD, HEAD, STATUS, GREATER_THAN,
  }) => {
    const keyPair = generateKeyPair();
    const hash = "a".repeat(64);
    const auth = buildAuthEvent(keyPair, { t: "upload", x: [hash], server: baseUrl });

    const res = await HEAD("/upload", {
      baseUrl,
      headers: {
        Authorization: authHeader(auth),
        "X-SHA-256": hash,
        "X-Content-Type": "image/png",
        "X-Content-Length": "100",
      },
    });

    // HEAD /upload should return a valid status regardless of payment requirement
    MUST(STATUS(res, [200, 401, 402, 403], "HEAD /upload returns valid status"));

    if (res.status === 402) {
      // Spec: 402 on HEAD must still include payment method headers
      const hasCashu = res.headers.get("x-cashu") !== null;
      const hasLightning = res.headers.get("x-lightning") !== null;
      MUST(
        GREATER_THAN(
          (hasCashu ? 1 : 0) + (hasLightning ? 1 : 0),
          0,
          "HEAD /upload 402 includes payment method header",
        ),
      );
    }
    // Note: clients MUST NOT retry HEAD with payment proof — this is a
    // client-side requirement we can't directly test from server side
  })

  // ── Error handling for invalid payment proof ────────────────────────
  // Spec: "If the client fails to provide the payment proof the server MUST
  //        respond with 400 Bad Request and include a X-Reason header"
  .section("Invalid payment proof", async ({
    baseUrl, MUST, SHOULD, PUT, STATUS, GREATER_THAN,
  }) => {
    const keyPair = generateKeyPair();
    const blob = await generateTestImage(baseUrl);

    // Try uploading with a fake X-Cashu payment proof
    const res = await PUT("/upload", {
      baseUrl,
      body: blob.data,
      headers: {
        "Content-Type": "image/png",
        "X-Cashu": "invalid-payment-proof",
      },
    });

    // Server either accepts (no payment required) or rejects invalid proof
    MUST(STATUS(res, [200, 201, 400, 401, 402, 403], "upload with invalid payment proof returns valid status"));

    if (res.status === 400) {
      // Spec: "include a X-Reason header with a human-readable message"
      const reason = res.headers.get("x-reason");
      if (reason !== null) {
        SHOULD(GREATER_THAN(reason.length, 0, "X-Reason is human-readable on invalid payment"));
      }
    }
    // If server doesn't require payment, the upload may just succeed
  })

  .build();
