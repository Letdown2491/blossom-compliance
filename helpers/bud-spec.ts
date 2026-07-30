/**
 * BUD Spec Test Framework
 *
 * A spec-lexical testing DSL that mirrors the language and structure of BUD specifications.
 * Uses RFC 2119 keywords (MUST, SHOULD, MAY) as test assertions with appropriate severity.
 *
 * Example:
 * ```ts
 * export const { budId, mandatory, run } = BudTest("BUD-01", true)
 *   .section("Cross origin headers", async ({ MUST, GET }) => {
 *     const res = await GET("/");
 *     MUST(HEADER(res, "access-control-allow-origin", "*"));
 *   })
 *   .build();
 * ```
 */

import { apiRequest, apiRequestWithAuthRetry, type ApiResponse } from "./http.ts";
import { type KeyPair, buildAuthEvent, authHeader } from "./nostr.ts";
import { trackUpload, cleanupAll } from "./cleanup.ts";
import { sha256Hex } from "./crypto.ts";
import type { AssertResult } from "./assert.ts";

// Re-export for convenience
export type { AssertResult };

// ============================================================================
// Environment Detection
// ============================================================================

export const IS_BROWSER = typeof window !== "undefined" && typeof document !== "undefined";

// ============================================================================
// Core Result Tracking
// ============================================================================

const results: AssertResult[] = [];
let currentSection = "";
let currentBaseUrl = "";
let isMandatoryBud = true;

export function resetResults() {
  results.length = 0;
  currentSection = "";
  currentBaseUrl = "";
}

export function getResults(): AssertResult[] {
  return [...results];
}

function record(
  name: string,
  passed: boolean,
  opts?: {
    warn?: boolean;
    message?: string;
    detail?: string;
    authRequired?: boolean;
    skip?: boolean;
    fetchSkipped?: boolean;
  }
): boolean {
  const status = opts?.skip
    ? "skip"
    : passed
    ? "pass"
    : opts?.warn
    ? "warn"
    : "fail";

  const fullName = currentSection ? `${currentSection}: ${name}` : name;

  results.push({
    name: fullName,
    status,
    message: opts?.message ?? (passed ? undefined : "Assertion failed"),
    detail: opts?.detail,
    authRequired: opts?.authRequired,
  });

  // Fetch errors: record as skip but return false so callers abort the section
  if (opts?.skip) return !opts?.fetchSkipped;
  return passed;
}

// ============================================================================
// RFC 2119 Keywords
// ============================================================================

/**
 * MUST - The requirement is mandatory.
 * - For mandatory BUDs: failure is a FAIL (blocking)
 * - For optional BUDs: failure is a WARN (non-blocking)
 * - Fetch errors are always SKIP
 */
export function MUST(check: CheckResult, opts?: { detail?: string }): boolean {
  if (check.fetchSkipped) return record(check.name, false, { skip: true, message: check.message, detail: check.detail, fetchSkipped: true });
  return record(check.name, check.passed, {
    warn: !isMandatoryBud && !check.passed,
    message: check.message,
    detail: opts?.detail ?? check.detail,
    authRequired: check.authRequired,
  });
}

/**
 * MUST_NOT - The prohibition is mandatory.
 * Same severity rules as MUST.
 */
export function MUST_NOT(check: CheckResult, opts?: { detail?: string }): boolean {
  if (check.fetchSkipped) return record(check.name, false, { skip: true, message: check.message, detail: check.detail, fetchSkipped: true });
  return record(check.name, !check.passed, {
    warn: !isMandatoryBud && check.passed,
    message: check.message ?? `Expected condition to be false`,
    detail: opts?.detail ?? check.detail,
    authRequired: check.authRequired,
  });
}

/**
 * SHOULD - The requirement is recommended but not mandatory.
 * Failure is always a WARN (advisory per RFC 2119).
 */
export function SHOULD(check: CheckResult, opts?: { detail?: string }): boolean {
  if (check.fetchSkipped) return record(check.name, false, { skip: true, message: check.message, detail: check.detail, fetchSkipped: true });
  return record(check.name, check.passed, {
    warn: true,
    message: check.message,
    detail: opts?.detail ?? check.detail,
    authRequired: check.authRequired,
  });
}

/**
 * SHOULD_NOT - The prohibition is recommended but not mandatory.
 * Same severity as SHOULD.
 */
export function SHOULD_NOT(check: CheckResult, opts?: { detail?: string }): boolean {
  if (check.fetchSkipped) return record(check.name, false, { skip: true, message: check.message, detail: check.detail, fetchSkipped: true });
  return record(check.name, !check.passed, {
    warn: true,
    message: check.message ?? `Expected condition to be false`,
    detail: opts?.detail ?? check.detail,
    authRequired: check.authRequired,
  });
}

/**
 * MAY - The feature is optional.
 * - If feature appears implemented: failure is WARN
 * - If feature not implemented: SKIP
 */
export function MAY(check: CheckResult, opts?: { detail?: string; featureDetected?: boolean }): boolean {
  const featureDetected = opts?.featureDetected ?? true;

  // Network/CORS failures are never a compliance signal — skip, don't warn.
  if (check.fetchSkipped) {
    return record(check.name, false, { skip: true, message: check.message, detail: check.detail, fetchSkipped: true });
  }

  if (!featureDetected) {
    return record(check.name, false, { skip: true, message: "Optional feature not implemented" });
  }
  
  return record(check.name, check.passed, {
    warn: true,
    message: check.message,
    detail: opts?.detail ?? check.detail,
    authRequired: check.authRequired,
  });
}

/**
 * SKIP - Skip this test with a reason.
 */
export function SKIP(name: string, reason: string): void {
  record(name, false, { skip: true, message: reason });
}

// ============================================================================
// Check Result Type
// ============================================================================

export interface CheckResult {
  name: string;
  passed: boolean;
  message?: string;
  detail?: string;
  authRequired?: boolean;
  fetchSkipped?: boolean;
}

// ============================================================================
// HTTP Response Checks
// ============================================================================

const FETCH_SKIP_MSG = "Request failed (network/CORS error) — skipped";

function fetchErrorCheck(res: ApiResponse, label: string): CheckResult | null {
  if (res.fetchError) {
    return { name: label, passed: false, message: FETCH_SKIP_MSG, detail: res.fetchError, fetchSkipped: true };
  }
  return null;
}

/**
 * STATUS - Check that response status matches expected code(s).
 */
export function STATUS(
  res: ApiResponse,
  expected: number | number[],
  name?: string
): CheckResult {
  const codes = Array.isArray(expected) ? expected : [expected];
  const expectedStr = codes.length === 1 ? `${codes[0]}` : `one of [${codes.join(", ")}]`;
  const label = name ?? `response status is ${expectedStr}`;
  const fe = fetchErrorCheck(res, label);
  if (fe) return fe;
  const passed = codes.includes(res.status);

  return {
    name: label,
    passed,
    message: passed ? undefined : `Expected status ${expectedStr}, got ${res.status}`,
    detail: resDetail(res),
  };
}

/**
 * STATUS_SUCCESS - Check for 2xx status code.
 */
export function STATUS_SUCCESS(res: ApiResponse, name?: string): CheckResult {
  const label = name ?? "response status is 2xx";
  const fe = fetchErrorCheck(res, label);
  if (fe) return fe;
  const passed = res.status >= 200 && res.status < 300;
  return {
    name: label,
    passed,
    message: passed ? undefined : `Expected 2xx status, got ${res.status}`,
    detail: resDetail(res),
  };
}

/**
 * STATUS_ERROR - Check for 4xx/5xx status code.
 */
export function STATUS_ERROR(res: ApiResponse, name?: string): CheckResult {
  const label = name ?? "response status is 4xx/5xx";
  const fe = fetchErrorCheck(res, label);
  if (fe) return fe;
  const passed = res.status >= 400;
  return {
    name: label,
    passed,
    message: passed ? undefined : `Expected error status (>=400), got ${res.status}`,
    detail: resDetail(res),
  };
}

/**
 * HEADER - Check that response header matches expected value.
 * Special values:
 * - DEFINED: header is present (any non-null value)
 * - MISSING: header is absent (null)
 * - CONTAINS(value): header contains substring
 * - MATCHES(regex): header matches pattern
 */
export const HEADER_DEFINED: unique symbol = Symbol("HEADER_DEFINED");
export const HEADER_MISSING: unique symbol = Symbol("HEADER_MISSING");

export function HEADER(
  res: ApiResponse,
  name: string,
  expected: string | typeof HEADER_DEFINED | typeof HEADER_MISSING | RegExp
): CheckResult {
  const headerName = name.toLowerCase();
  const fe = fetchErrorCheck(res, `header ${headerName}`);
  if (fe) return fe;

  const value = res.headers.get(name);

  if (expected === HEADER_DEFINED) {
    return {
      name: `header ${headerName} is present`,
      passed: value !== null,
      message: value !== null ? undefined : `Expected header ${headerName} to be present`,
      detail: headerDetail(res.headers, name),
    };
  }

  if (expected === HEADER_MISSING) {
    return {
      name: `header ${headerName} is absent`,
      passed: value === null,
      message: value === null ? undefined : `Expected header ${headerName} to be absent, got ${value}`,
      detail: headerDetail(res.headers, name),
    };
  }

  if (expected instanceof RegExp) {
    return {
      name: `header ${headerName} matches ${expected}`,
      passed: value !== null && expected.test(value),
      message: value !== null && expected.test(value) ? undefined : `Expected header ${headerName} to match ${expected}, got ${value}`,
      detail: headerDetail(res.headers, name),
    };
  }

  // Exact match (case-insensitive for header values)
  const passed = value !== null && value.toLowerCase() === expected.toLowerCase();
  return {
    name: `header ${headerName} is "${expected}"`,
    passed,
    message: passed ? undefined : `Expected header ${headerName} to be "${expected}", got ${value}`,
    detail: headerDetail(res.headers, name),
  };
}

export function HEADER_CONTAINS(
  res: ApiResponse,
  name: string,
  substring: string
): CheckResult {
  const headerName = name.toLowerCase();
  const fe = fetchErrorCheck(res, `header ${headerName} contains "${substring}"`);
  if (fe) return fe;

  const value = res.headers.get(name);
  const passed = value !== null && value.toLowerCase().includes(substring.toLowerCase());

  return {
    name: `header ${headerName} contains "${substring}"`,
    passed,
    message: passed ? undefined : `Expected header ${headerName} to contain "${substring}", got ${value}`,
    detail: headerDetail(res.headers, name),
  };
}

// ============================================================================
// Value Checks
// ============================================================================

/**
 * EQUALS - Check that actual equals expected.
 */
export function EQUALS<T>(actual: T, expected: T, name: string): CheckResult {
  return {
    name,
    passed: actual === expected,
    message: actual === expected ? undefined : `Expected ${fmtVal(expected)}, got ${fmtVal(actual)}`,
  };
}

/**
 * NOT_EQUALS - Check that actual does not equal expected.
 */
export function NOT_EQUALS<T>(actual: T, notExpected: T, name: string): CheckResult {
  return {
    name,
    passed: actual !== notExpected,
    message: actual !== notExpected ? undefined : `Expected value not to equal ${fmtVal(notExpected)}`,
  };
}

/**
 * ONE_OF - Check that actual is one of the expected values.
 */
export function ONE_OF<T>(actual: T, expected: T[], name: string): CheckResult {
  return {
    name,
    passed: expected.includes(actual),
    message: expected.includes(actual)
      ? undefined
      : `Expected one of [${expected.map(fmtVal).join(", ")}], got ${fmtVal(actual)}`,
  };
}

/**
 * DEFINED - Check that value is not null/undefined.
 */
export function DEFINED<T>(value: T, name: string): CheckResult {
  const passed = value !== null && value !== undefined;
  return {
    name,
    passed,
    message: passed ? undefined : `Expected defined value, got ${fmtVal(value)}`,
  };
}

/**
 * TRUTHY - Check that value is truthy.
 */
export function TRUTHY(value: unknown, name: string): CheckResult {
  return {
    name,
    passed: !!value,
    message: !!value ? undefined : `Expected truthy value, got ${fmtVal(value)}`,
  };
}

/**
 * GREATER_THAN - Check that value > threshold.
 */
export function GREATER_THAN(value: number, threshold: number, name: string): CheckResult {
  return {
    name,
    passed: value > threshold,
    message: value > threshold ? undefined : `Expected ${value} > ${threshold}`,
  };
}

/**
 * GREATER_THAN_OR_EQUAL - Check that value >= threshold.
 */
export function GREATER_THAN_OR_EQUAL(value: number, threshold: number, name: string): CheckResult {
  return {
    name,
    passed: value >= threshold,
    message: value >= threshold ? undefined : `Expected ${value} >= ${threshold}`,
  };
}

/**
 * LESS_THAN - Check that value < threshold.
 */
export function LESS_THAN(value: number, threshold: number, name: string): CheckResult {
  return {
    name,
    passed: value < threshold,
    message: value < threshold ? undefined : `Expected ${value} < ${threshold}`,
  };
}

/**
 * MATCHES - Check that string matches regex.
 */
export function MATCHES(value: string, pattern: RegExp, name: string): CheckResult {
  return {
    name,
    passed: pattern.test(value),
    message: pattern.test(value) ? undefined : `Expected ${fmtVal(value)} to match ${pattern}`,
  };
}

/**
 * CONTAINS - Check that string contains substring.
 */
export function CONTAINS(value: string, substring: string, name: string): CheckResult {
  return {
    name,
    passed: value.includes(substring),
    message: value.includes(substring) ? undefined : `Expected string to contain "${substring}"`,
  };
}

/**
 * IS_ARRAY - Check that value is an array.
 */
export function IS_ARRAY(value: unknown, name: string): CheckResult {
  return {
    name,
    passed: Array.isArray(value),
    message: Array.isArray(value) ? undefined : `Expected array, got ${typeof value}`,
  };
}

/**
 * HASH_MATCHES - Check that content hash equals expected SHA-256.
 */
export async function HASH_MATCHES(
  data: Uint8Array,
  expectedSha256: string,
  name: string
): Promise<CheckResult> {
  const actual = await sha256Hex(data);
  return {
    name,
    passed: actual === expectedSha256,
    message: actual === expectedSha256 ? undefined : `Hash mismatch: expected ${expectedSha256}, got ${actual}`,
  };
}

// ============================================================================
// Blob Descriptor Checks
// ============================================================================

export interface BlobDescriptor {
  url: string;
  sha256: string;
  size: number;
  type: string;
  uploaded: number;
}

export function parseDescriptor(json: unknown): BlobDescriptor | null {
  if (!json || typeof json !== "object") return null;
  const d = json as Record<string, unknown>;
  if (
    typeof d.url !== "string" ||
    typeof d.sha256 !== "string" ||
    typeof d.size !== "number" ||
    typeof d.type !== "string" ||
    typeof d.uploaded !== "number"
  )
    return null;
  return d as unknown as BlobDescriptor;
}

/**
 * REACHABLE - Check that a request completed at the transport level.
 * Unlike other combinators a fetch error is a hard FAIL here, not a skip:
 * for BUD-00 "is the server reachable" the network error *is* the result.
 */
export function REACHABLE(res: ApiResponse, name: string): CheckResult {
  if (res.fetchError) {
    return { name, passed: false, message: `Server unreachable: ${res.fetchError}`, detail: res.fetchError };
  }
  return {
    name,
    passed: res.status > 0 && res.status < 500,
    message: res.status > 0 && res.status < 500 ? undefined : `Expected a non-5xx HTTP response, got status ${res.status}`,
    detail: resDetail(res),
  };
}

/**
 * DESCRIPTOR - Check that response body is a valid Blob Descriptor.
 */
export function DESCRIPTOR(res: ApiResponse, name?: string): CheckResult & { descriptor?: BlobDescriptor } {
  const fe = fetchErrorCheck(res, name ?? "response body is a valid Blob Descriptor");
  if (fe) return fe;

  const json = res.json();
  const descriptor = parseDescriptor(json);
  const passed = descriptor !== null;

  return {
    name: name ?? "response body is a valid Blob Descriptor",
    passed,
    message: passed ? undefined : "Expected valid Blob Descriptor with url, sha256, size, type, uploaded fields",
    detail: resDetail(res),
    descriptor: descriptor ?? undefined,
  };
}

/**
 * DESCRIPTOR_FIELDS - Check that descriptor has all required fields with correct types.
 */
export function DESCRIPTOR_FIELDS(d: BlobDescriptor | undefined, name?: string): CheckResult {
  if (!d) {
    return {
      name: name ?? "descriptor has required fields",
      passed: false,
      message: "Descriptor is null/undefined",
    };
  }

  const fields = ["url", "sha256", "size", "type", "uploaded"] as const;
  const missing = fields.filter((f) => d[f] === undefined || d[f] === null);

  return {
    name: name ?? "descriptor has required fields",
    passed: missing.length === 0,
    message: missing.length === 0 ? undefined : `Missing fields: ${missing.join(", ")}`,
  };
}

/**
 * DESCRIPTOR_HASH - Check that descriptor sha256 matches expected.
 */
export function DESCRIPTOR_HASH(d: BlobDescriptor | undefined, expected: string, name?: string): CheckResult {
  return {
    name: name ?? "descriptor sha256 matches blob",
    passed: d?.sha256 === expected,
    message: d?.sha256 === expected ? undefined : `Expected sha256 ${expected}, got ${d?.sha256}`,
  };
}

// ============================================================================
// HTTP Request Helpers
// ============================================================================

export interface RequestOptions {
  body?: Uint8Array | string | null;
  headers?: Record<string, string>;
  baseUrl: string;
  /** "manual" keeps 3xx responses observable instead of transparently following them. */
  redirect?: RequestRedirect;
}

/**
 * GET - Make a GET request.
 */
export async function GET(path: string, opts: RequestOptions): Promise<ApiResponse> {
  return apiRequest("GET", path, opts);
}

/**
 * HEAD - Make a HEAD request.
 */
export async function HEAD(path: string, opts: RequestOptions): Promise<ApiResponse> {
  return apiRequest("HEAD", path, opts);
}

/**
 * PUT - Make a PUT request.
 */
export async function PUT(path: string, opts: RequestOptions): Promise<ApiResponse> {
  return apiRequest("PUT", path, opts);
}

/**
 * DELETE - Make a DELETE request.
 */
export async function DELETE(path: string, opts: RequestOptions): Promise<ApiResponse> {
  return apiRequest("DELETE", path, opts);
}

/**
 * OPTIONS - Make an OPTIONS request.
 */
export async function OPTIONS(path: string, opts: RequestOptions): Promise<ApiResponse> {
  return apiRequest("OPTIONS", path, opts);
}

export interface AuthRequestOptions extends RequestOptions {
  keyPair: KeyPair;
  t: "get" | "upload" | "list" | "delete" | "media" | "report";
  x?: string[];
  sha256?: string;
}

/**
 * GET_WITH_AUTH - GET with automatic auth retry on 401.
 */
export async function GET_WITH_AUTH(
  path: string,
  opts: AuthRequestOptions
): Promise<ApiResponse & { authRequired: boolean }> {
  const { res, authRequired } = await apiRequestWithAuthRetry("GET", path, opts);
  return { ...res, authRequired };
}

/**
 * PUT_WITH_AUTH - PUT with automatic auth retry on 401.
 */
export async function PUT_WITH_AUTH(
  path: string,
  opts: AuthRequestOptions
): Promise<ApiResponse & { authRequired: boolean }> {
  const { res, authRequired } = await apiRequestWithAuthRetry("PUT", path, opts);
  return { ...res, authRequired };
}

/**
 * DELETE_WITH_AUTH - DELETE with automatic auth retry on 401.
 */
export async function DELETE_WITH_AUTH(
  path: string,
  opts: AuthRequestOptions
): Promise<ApiResponse & { authRequired: boolean }> {
  const { res, authRequired } = await apiRequestWithAuthRetry("DELETE", path, opts);
  return { ...res, authRequired };
}

// ============================================================================
// Test Structure Helpers
// ============================================================================

/**
 * SECTION - Group tests under a named section.
 * Sets the current section name for all assertions within.
 */
export async function SECTION<T>(
  name: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = currentSection;
  currentSection = name;
  try {
    return await fn();
  } finally {
    currentSection = prev;
  }
}

/**
 * AUTH_REQUIRED - Mark the last assertion as requiring auth.
 */
export function AUTH_REQUIRED(required: boolean = true): void {
  const last = results[results.length - 1];
  if (last) {
    last.authRequired = required;
  }
}

/**
 * TRACK_UPLOAD - Track an upload for cleanup.
 * Always call this right after an upload, even if the upload failed —
 * the cleanup will just get a 404 which is harmless.
 */
export function TRACK_UPLOAD(sha256: string, keyPair: KeyPair): void {
  trackUpload(sha256, keyPair, currentBaseUrl);
}

/**
 * CLEANUP - Clean up all tracked uploads.
 */
export async function CLEANUP(baseUrl?: string): Promise<void> {
  await cleanupAll(baseUrl);
}

// ============================================================================
// BudTest Builder
// ============================================================================

type SectionFn = (ctx: {
  baseUrl: string;
  MUST: typeof MUST;
  MUST_NOT: typeof MUST_NOT;
  SHOULD: typeof SHOULD;
  SHOULD_NOT: typeof SHOULD_NOT;
  MAY: typeof MAY;
  SKIP: typeof SKIP;
  GET: typeof GET;
  HEAD: typeof HEAD;
  PUT: typeof PUT;
  DELETE: typeof DELETE;
  OPTIONS: typeof OPTIONS;
  GET_WITH_AUTH: typeof GET_WITH_AUTH;
  PUT_WITH_AUTH: typeof PUT_WITH_AUTH;
  DELETE_WITH_AUTH: typeof DELETE_WITH_AUTH;
  STATUS: typeof STATUS;
  STATUS_SUCCESS: typeof STATUS_SUCCESS;
  STATUS_ERROR: typeof STATUS_ERROR;
  HEADER: typeof HEADER;
  HEADER_CONTAINS: typeof HEADER_CONTAINS;
  HEADER_DEFINED: typeof HEADER_DEFINED;
  HEADER_MISSING: typeof HEADER_MISSING;
  EQUALS: typeof EQUALS;
  NOT_EQUALS: typeof NOT_EQUALS;
  ONE_OF: typeof ONE_OF;
  DEFINED: typeof DEFINED;
  TRUTHY: typeof TRUTHY;
  GREATER_THAN: typeof GREATER_THAN;
  GREATER_THAN_OR_EQUAL: typeof GREATER_THAN_OR_EQUAL;
  LESS_THAN: typeof LESS_THAN;
  MATCHES: typeof MATCHES;
  CONTAINS: typeof CONTAINS;
  IS_ARRAY: typeof IS_ARRAY;
  HASH_MATCHES: typeof HASH_MATCHES;
  DESCRIPTOR: typeof DESCRIPTOR;
  DESCRIPTOR_FIELDS: typeof DESCRIPTOR_FIELDS;
  DESCRIPTOR_HASH: typeof DESCRIPTOR_HASH;
  SECTION: typeof SECTION;
  AUTH_REQUIRED: typeof AUTH_REQUIRED;
  TRACK_UPLOAD: typeof TRACK_UPLOAD;
  CLEANUP: typeof CLEANUP;
}) => Promise<void>;

/**
 * Implemented check — a probe that determines if the server supports this BUD.
 * If the check returns false, all sections are skipped instead of producing warnings.
 */
export interface ImplementedCheck {
  /** Human-readable name for the skip result (e.g. "PUT /mirror returns 4xx") */
  name: string;
  /** Async function returning true if the BUD is implemented */
  check: (baseUrl: string) => Promise<boolean>;
}

export interface BudTestBuilder {
  budId: string;
  mandatory: boolean;
  /** Gate: if the check returns false, the entire BUD is skipped */
  implemented(check: ImplementedCheck): BudTestBuilder;
  section(name: string, fn: SectionFn, opts?: { browserSkip?: string }): BudTestBuilder;
  build(): { budId: string; mandatory: boolean; description?: string; run: (baseUrl: string) => Promise<AssertResult[]> };
}

/**
 * BudTest - Create a BUD test suite with spec-lexical assertions.
 *
 * Usage:
 * ```ts
 * export const { budId, mandatory, run } = BudTest("BUD-04", false)
 *   .implemented({
 *     name: "PUT /mirror endpoint exists",
 *     check: async (baseUrl) => (await PUT("/mirror", { body: '{}', baseUrl })).status !== 404,
 *   })
 *   .section("PUT /mirror", async ({ MUST, PUT, STATUS, baseUrl }) => {
 *     // ...
 *   })
 *   .build();
 * ```
 *
 * When `implemented` is provided and returns false, every section is skipped
 * with a single "BUD not implemented" result instead of running and producing
 * a wall of individual warnings.
 */
export function BudTest(id: string, mandatory: boolean): BudTestBuilder {
  const sections: { name: string; fn: SectionFn; browserSkip?: string }[] = [];
  let implementedCheck: ImplementedCheck | undefined;

  const builder: BudTestBuilder = {
    budId: id,
    mandatory,
    implemented(check: ImplementedCheck): BudTestBuilder {
      implementedCheck = check;
      return builder;
    },
    section(name: string, fn: SectionFn, opts?: { browserSkip?: string }): BudTestBuilder {
      sections.push({ name, fn, browserSkip: opts?.browserSkip });
      return builder;
    },
    build() {
      return {
        budId: id,
        mandatory,
        async run(baseUrl: string): Promise<AssertResult[]> {
          resetResults();
          isMandatoryBud = mandatory;
          currentBaseUrl = baseUrl;

          // Optional BUD: short-circuit if the implemented gate fails
          if (!mandatory && implementedCheck) {
            let isImplemented: boolean;
            try {
              isImplemented = await implementedCheck.check(baseUrl);
            } catch {
              isImplemented = false;
            }

            if (!isImplemented) {
              for (const { name } of sections) {
                record(name, false, {
                  skip: true,
                  message: `BUD-${id.replace("BUD-", "")} not implemented`,
                });
              }
              currentSection = "";
              return getResults();
            }
          }

          const ctx = {
            baseUrl,
            MUST,
            MUST_NOT,
            SHOULD,
            SHOULD_NOT,
            MAY,
            SKIP,
            GET,
            HEAD,
            PUT,
            DELETE,
            OPTIONS,
            GET_WITH_AUTH,
            PUT_WITH_AUTH,
            DELETE_WITH_AUTH,
            STATUS,
            STATUS_SUCCESS,
            STATUS_ERROR,
            HEADER,
            HEADER_CONTAINS,
            HEADER_DEFINED,
            HEADER_MISSING,
            EQUALS,
            NOT_EQUALS,
            ONE_OF,
            DEFINED,
            TRUTHY,
            GREATER_THAN,
            GREATER_THAN_OR_EQUAL,
            LESS_THAN,
            MATCHES,
            CONTAINS,
            IS_ARRAY,
            HASH_MATCHES,
            DESCRIPTOR,
            DESCRIPTOR_FIELDS,
            DESCRIPTOR_HASH,
            REACHABLE,
            SECTION,
            AUTH_REQUIRED,
            TRACK_UPLOAD,
            CLEANUP,
          };

          for (const { name, fn, browserSkip } of sections) {
            // Skip sections that are known to fail in browsers
            if (browserSkip && typeof window !== "undefined") {
              currentSection = name;
              record(name, false, { skip: true, message: `Skipped in browser: ${browserSkip}` });
              currentSection = "";
              continue;
            }
            currentSection = name;
            try {
              await fn(ctx);
            } catch (err) {
              // Record unhandled errors as failures (warn only, for optional BUDs)
              record(name, false, {
                warn: !isMandatoryBud,
                message: err instanceof Error ? err.message : String(err),
                detail: err instanceof Error ? err.stack : undefined,
              });
            }
          }

          currentSection = "";

          // Auto-cleanup all tracked uploads
          try { await cleanupAll(baseUrl); } catch {}

          currentBaseUrl = "";
          return getResults();
        },
      };
    },
  };

  return builder;
}

// ============================================================================
// Utility Functions
// ============================================================================

function fmtVal(v: unknown): string {
  if (v === null) return "null";
  if (v === undefined) return "undefined";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

function resDetail(res: ApiResponse): string {
  const parts: string[] = [`HTTP ${res.status}`];
  const reason = res.headers.get("x-reason");
  if (reason) parts.push(`X-Reason: ${reason}`);
  const bodySnippet = res.body?.substring(0, 200).trim();
  if (bodySnippet) parts.push(`Body: ${bodySnippet}`);
  return parts.join(" | ");
}

function headerDetail(headers: Headers, ...names: string[]): string {
  const parts = names.map((n) => `${n}: ${headers.get(n) ?? "(missing)"}`);
  return parts.join(", ");
}

// ============================================================================
// Upload Success Codes
// ============================================================================

export const UPLOAD_SUCCESS = [200, 201, 202] as const;

/**
 * Statuses that mean "this endpoint is not implemented here":
 * 404 (route absent), 405 (route exists but not for this verb), 501 (explicit).
 * Optional-BUD gates use this so a missing endpoint SKIPs instead of producing
 * a wall of failures for features the server never claimed to support.
 */
export const NOT_IMPLEMENTED_STATUS: readonly number[] = [404, 405, 501];

export function isUploadSuccess(status: number): boolean {
  return UPLOAD_SUCCESS.includes(status as any);
}
