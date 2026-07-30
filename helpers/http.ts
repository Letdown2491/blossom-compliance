import { buildAuthEvent, authHeader, type KeyPair } from "./nostr.ts";

export const UPLOAD_SUCCESS = [200, 201, 202] as const;
export function isUploadSuccess(status: number): boolean {
  return (UPLOAD_SUCCESS as readonly number[]).includes(status);
}

export interface ApiResponse {
  status: number;
  headers: Headers;
  body: string;
  bodyBytes: Uint8Array | null;
  json: () => unknown;
  fetchError?: string;
}

function fetchErrorResponse(err: unknown): ApiResponse {
  return {
    status: 0,
    headers: new Headers(),
    body: "",
    bodyBytes: null,
    fetchError: err instanceof Error ? err.message : String(err),
    json: () => null,
  };
}

export async function apiRequest(
  method: string,
  path: string,
  opts?: {
    body?: Uint8Array | string | null;
    headers?: Record<string, string>;
    baseUrl?: string;
    redirect?: RequestRedirect;
  },
): Promise<ApiResponse> {
  const baseUrl = opts?.baseUrl;
  if (!baseUrl) {
    throw new Error("baseUrl is required");
  }

  const headers: Record<string, string> = { ...opts?.headers };
  let body: BodyInit | null = null;

  if (opts?.body != null) {
    body = typeof opts.body === "string" ? opts.body : opts.body;
  }

  const url = `${baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;

  let res: Response;
  const maxRetries = 5;
  const baseDelay = 1000;

  function getRetryDelay(status: number, headers: Headers, attempt: number): number | null {
    if (status === 429) {
      const retryAfter = headers.get("retry-after");
      if (retryAfter) {
        // Retry-After can be seconds or an HTTP-date
        const asSeconds = Number(retryAfter);
        if (!isNaN(asSeconds) && asSeconds > 0) {
          return Math.min(asSeconds * 1000, 30_000);
        }
        const asDate = new Date(retryAfter);
        if (!isNaN(asDate.getTime())) {
          return Math.min(Math.max(asDate.getTime() - Date.now(), 0), 30_000);
        }
      }
      // No valid Retry-After — exponential backoff
      return Math.min(baseDelay * Math.pow(2, attempt), 16_000);
    }
    if (status === 502) {
      return baseDelay * Math.pow(2, attempt);
    }
    return null;
  }

  try {
    for (let attempt = 0; ; attempt++) {
      res = await fetch(url, { method, headers, body, redirect: opts?.redirect ?? "follow" });
      const delay = getRetryDelay(res.status, res.headers, attempt);
      if (delay === null || attempt >= maxRetries) break;
      await new Promise((r) => setTimeout(r, delay));
    }
  } catch (err) {
    return fetchErrorResponse(err);
  }

  const contentType = res.headers.get("content-type") ?? "";
  const isBinary = !contentType.includes("text/") && !contentType.includes("json") && !contentType.includes("html") && !contentType.includes("xml");

  let bodyText = "";
  let bodyBytes: Uint8Array | null = null;

  if (method === "HEAD") {
    // NOTE: per the Fetch standard a HEAD response body is always null, so a body
    // sent by the server is NOT observable here. Do not assert emptiness on this.
    bodyText = "";
  } else if (res.status === 204 || res.status === 304 || (res.status >= 300 && res.status < 400 && opts?.redirect === "manual")) {
    bodyText = "";
  } else if (isBinary || contentType.includes("image/") || contentType.includes("octet-stream") || contentType.includes("application/pdf")) {
    const buf = await res.arrayBuffer();
    bodyBytes = new Uint8Array(buf);
    bodyText = "";
  } else {
    bodyText = await res.text();
  }

  return {
    status: res.status,
    headers: res.headers,
    body: bodyText,
    bodyBytes,
    json: () => {
      try {
        return JSON.parse(bodyText || (bodyBytes ? new TextDecoder().decode(bodyBytes) : ""));
      } catch {
        return null;
      }
    },
  };
}

export interface AuthRetryResult {
  res: ApiResponse;
  authRequired: boolean;
}

export async function apiRequestWithAuthRetry(
  method: string,
  path: string,
  opts: {
    body?: Uint8Array | string | null;
    headers?: Record<string, string>;
    baseUrl?: string;
    keyPair: KeyPair;
    t: "get" | "upload" | "list" | "delete" | "media" | "report";
    x?: string[];
    sha256?: string;
  },
): Promise<AuthRetryResult> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.sha256 && !headers["X-SHA-256"]) {
    headers["X-SHA-256"] = opts.sha256;
  }
  const res = await apiRequest(method, path, { ...opts, headers });

  // Retry with auth on any client error that plausibly means "authorization missing".
  // Spec says 401, but real servers also answer 400 ("missing auth event") or 403.
  // Previously only 401 triggered a retry, so those servers produced cascading false
  // failures across the whole suite (every upload-dependent section aborted).
  const MAYBE_NEEDS_AUTH = [400, 401, 403];
  if (!MAYBE_NEEDS_AUTH.includes(res.status)) {
    return { res, authRequired: false };
  }

  const server = opts.baseUrl ?? "";
  const auth = buildAuthEvent(opts.keyPair, { t: opts.t, x: opts.x, server });
  const retryHeaders: Record<string, string> = { ...headers, Authorization: authHeader(auth) };
  const retryRes = await apiRequest(method, path, { ...opts, headers: retryHeaders });

  // The retry fixed it => the endpoint genuinely requires authorization.
  if (retryRes.status >= 200 && retryRes.status < 300) {
    return { res: retryRes, authRequired: true };
  }
  // Preserve prior behaviour for a spec-correct 401.
  if (res.status === 401) {
    return { res: retryRes, authRequired: true };
  }
  // Auth didn't help — the original non-401 status was the server's real answer.
  return { res, authRequired: false };
}
