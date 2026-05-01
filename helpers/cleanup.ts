import { apiRequest } from "./http.ts";
import { buildAuthEvent, authHeader, type KeyPair } from "./nostr.ts";

const tracked: { sha256: string; keyPair: KeyPair; baseUrl?: string }[] = [];

export function trackUpload(sha256: string, keyPair: KeyPair, baseUrl?: string) {
  tracked.push({ sha256, keyPair, baseUrl });
}

export async function cleanupAll(explicitBaseUrl?: string) {
  const entries = [...tracked];
  tracked.length = 0;
  const results = await Promise.allSettled(
    entries.map(async ({ sha256, keyPair, baseUrl }) => {
      const serverUrl = explicitBaseUrl ?? baseUrl;
      if (!serverUrl) return;
      const auth = buildAuthEvent(keyPair, { t: "delete", x: [sha256], server: serverUrl.replace(/\/+$/, "") });
      const res = await apiRequest("DELETE", `/${sha256}`, {
        baseUrl: serverUrl,
        headers: { Authorization: authHeader(auth) },
      });
      if (res.status >= 400 && res.status !== 404) {
        console.warn(`  cleanup: DELETE /${sha256.slice(0, 12)}... → ${res.status} ${res.body.slice(0, 100)}`);
      }
    }),
  );
  return results;
}
