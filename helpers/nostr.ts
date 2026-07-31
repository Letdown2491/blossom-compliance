import { generateSecretKey, getPublicKey, finalizeEvent, NostrEvent, EventTemplate } from "nostr-tools";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";
import { base64, base64url } from "@scure/base";

export interface KeyPair {
  sk: Uint8Array;
  skHex: string;
  pk: string;
}

/** A nostr secret key is 32 bytes, i.e. exactly 64 hex characters. */
const SK_HEX_RE = /^[0-9a-fA-F]{64}$/;

export function generateKeyPair(): KeyPair {
  const pinnedSk = typeof process !== "undefined" ? process.env.BLOSSOM_TEST_SK : undefined;
  // Validate before handing off to hexToBytes, which otherwise throws deep inside
  // nostr-tools with a stack trace that gives no hint about the env var.
  if (pinnedSk && !SK_HEX_RE.test(pinnedSk)) {
    throw new Error(
      `BLOSSOM_TEST_SK must be a 64-character hex secret key (32 bytes); got ${pinnedSk.length} character(s). ` +
        `Generate one with: openssl rand -hex 32`,
    );
  }
  const sk = pinnedSk ? hexToBytes(pinnedSk) : generateSecretKey();
  const skHex = bytesToHex(sk);
  const pk = getPublicKey(sk);
  return { sk, skHex, pk };
}

/**
 * BUD-11 (Tag scoping): the `server` tag value "MUST be a lowercase domain name
 * only (e.g. `cdn.example.com`), not a full URL". Strip scheme, port, path.
 */
export function serverDomain(server: string): string {
  try {
    return new URL(server).hostname.toLowerCase();
  } catch {
    // Not a parseable URL — fall back to stripping scheme/path/port manually.
    return server
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
      .replace(/[/?#].*$/, "")
      .replace(/:\d+$/, "")
      .toLowerCase();
  }
}

export function buildAuthEvent(
  keyPair: KeyPair,
  opts: {
    t: "get" | "upload" | "list" | "delete" | "media" | "report";
    x?: string[];
    /**
     * Server(s) to scope the token to. An array emits one `server` tag per
     * entry; omitting it emits none (BUD-11: an unscoped token is valid on
     * any server). Callers making real requests should always pass the target.
     */
    server?: string | string[];
    expiration?: number;
    content?: string;
  },
): NostrEvent {
  const now = Math.floor(Date.now() / 1000);
  const servers =
    opts.server === undefined
      ? []
      : (Array.isArray(opts.server) ? opts.server : [opts.server]).map(serverDomain);
  const template: EventTemplate = {
    kind: 24242,
    // BUD-11 validation rule 2: created_at MUST be in the past.
    // Backdate by 1s so servers with a slightly slower clock don't reject the token.
    created_at: now - 1,
    tags: [
      ["t", opts.t],
      ["expiration", String(opts.expiration ?? now + 300)],
    ],
    content: opts.content ?? `Blossom compliance test - ${opts.t}`,
  };

  if (opts.x) {
    for (const hash of opts.x) {
      template.tags.push(["x", hash]);
    }
  }

  for (const server of servers) {
    template.tags.push(["server", server]);
  }

  return finalizeEvent(template, keyPair.sk);
}

export function eventToBase64(event: NostrEvent): string {
  return base64url.encode(new TextEncoder().encode(JSON.stringify(event)));
}

export function eventToStandardBase64(event: NostrEvent): string {
  return base64.encode(new TextEncoder().encode(JSON.stringify(event)));
}

export function authHeader(event: NostrEvent): string {
  return `Nostr ${eventToBase64(event)}`;
}

export function authHeaderStandardBase64(event: NostrEvent): string {
  return `Nostr ${eventToStandardBase64(event)}`;
}
