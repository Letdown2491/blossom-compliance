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
  const maxRetries = 3;
  const baseDelay = 1000;

  try {
    for (let attempt = 0; ; attempt++) {
      res = await fetch(url, { method, headers, body });
      if (res.status !== 502 || attempt >= maxRetries) break;
      const delay = baseDelay * Math.pow(2, attempt);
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
  if (res.status !== 401) {
    return { res, authRequired: false };
  }
  const server = opts.baseUrl?.replace(/\/+$/, "") ?? "";
  const auth = buildAuthEvent(opts.keyPair, { t: opts.t, x: opts.x, server });
  const retryHeaders: Record<string, string> = { ...headers, Authorization: authHeader(auth) };
  const retryRes = await apiRequest(method, path, { ...opts, headers: retryHeaders });
  return { res: retryRes, authRequired: true };
}
