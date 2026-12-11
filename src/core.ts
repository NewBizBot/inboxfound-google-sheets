/**
 * Pure, runtime-agnostic core logic for the InboxFound Google Sheets Add-on.
 *
 * Designed to execute identically in Node (Vitest) and Google Apps Script V8
 * with zero Node-only or DOM-only globals (no `URL`, `TextEncoder`, or `crypto`).
 */

export const INBOXFOUND_API_BASE = "https://inboxfound.com/api/v1";
export const API_KEY_PROPERTY = "INBOXFOUND_API_KEY";
export const CACHE_TTL_SECONDS = 21_600; // 6 hours (Apps Script CacheService maximum)
export const MAX_CACHE_KEY_LENGTH = 250; // Apps Script CacheService hard key length limit
export const BATCH_SUBMIT_MAX = 1_000; // POST /api/v1/{find,verify}/batch max jobs
export const BATCH_POLL_MAX = 20; // POST /api/v1/jobs/batch max ids per call
export const DEFAULT_BATCH_SUBMIT_CHUNK = 20;

export const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9_-]{16,100}$/;
export const API_KEY_RE = /^ak_[A-Za-z0-9_-]{20,512}$/;

const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const INVISIBLE_EDGE_RE = /[\u200b\ufeff]/g;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d+(\.\d+){3}$/;
const EMAIL_LOCAL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/;

/**
 * Upstream verification statuses treated as unresolved / catch-all candidates
 * eligible for InboxFound Catch-All Rescue verification.
 */
export const CATCH_ALL_RESCUE_TOKENS: readonly string[] = [
  "catch_all",
  "catchall",
  "catch-all",
  "accept_all",
  "acceptall",
  "accept-all",
  "risky",
  "unknown",
  "inconclusive",
  "unverifiable",
  "unconfirmed",
  "grey",
  "gray",
  "yellow",
];

const CATCH_ALL_RESCUE_SET: ReadonlySet<string> = new Set(CATCH_ALL_RESCUE_TOKENS);

export type Operation = "find" | "verify";
export type VerifyPublicStatus = "valid" | "invalid" | "catch_all" | "unknown";

export interface NormalizedPersonName {
  mode: "full" | "split";
  name: string;
  firstName?: string;
  lastName?: string;
}

export type FindJobInput =
  | { name: string; domain: string }
  | { first_name: string; last_name: string; domain: string };

export interface DeduplicatedEntry<T> {
  key: string;
  item: T;
  indices: number[];
}

export interface DeduplicatedBatch<T> {
  unique: DeduplicatedEntry<T>[];
  duplicateCount: number;
}

export interface PublicJobResultLike {
  operation?: string;
  email?: string | null;
  status?: string | null;
  reason?: string | null;
  confidence?: string | null;
  mailbox?: string | null;
  provider?: string | null;
  domain?: string | null;
  catch_all?: boolean | null;
  role?: boolean;
  free?: boolean;
  disposable?: boolean;
  retryable?: boolean;
  checked_at?: string | null;
}

export interface PublicJobLike {
  id?: string;
  operation?: string;
  execution_state?: string;
  billing?: string;
  charged_micros?: number;
  rate_micros?: number;
  result?: PublicJobResultLike | null;
}

export interface CustomFindExtraction {
  value: string;
  cacheable: boolean;
  status: string;
}

export interface CustomVerifyExtraction {
  value: VerifyPublicStatus | "pending";
  cacheable: boolean;
}

export interface SuggestedColumns {
  nameCol: number | null;
  firstNameCol: number | null;
  lastNameCol: number | null;
  domainCol: number | null;
  emailCol: number | null;
  statusCol: number | null;
}

// ---------------------------------------------------------------------------
// Pure-JS SHA-256 (FIPS 180-4) for deterministic cache & idempotency keys
// ---------------------------------------------------------------------------

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function utf8Bytes(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return bytes;
}

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256Hex(input: string): string {
  const bytes = utf8Bytes(input);
  const bitLen = bytes.length * 8;
  const bitLenHi = Math.floor(bitLen / 0x100000000);
  const bitLenLo = bitLen >>> 0;

  bytes.push(0x80);
  while (bytes.length % 64 !== 56) {
    bytes.push(0);
  }
  bytes.push(
    (bitLenHi >>> 24) & 0xff,
    (bitLenHi >>> 16) & 0xff,
    (bitLenHi >>> 8) & 0xff,
    bitLenHi & 0xff,
    (bitLenLo >>> 24) & 0xff,
    (bitLenLo >>> 16) & 0xff,
    (bitLenLo >>> 8) & 0xff,
    bitLenLo & 0xff,
  );

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Array<number>(64);

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] =
        (((bytes[idx] ?? 0) << 24) |
          ((bytes[idx + 1] ?? 0) << 16) |
          ((bytes[idx + 2] ?? 0) << 8) |
          (bytes[idx + 3] ?? 0)) >>>
        0;
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

// ---------------------------------------------------------------------------
// Domain normalization & validation (mirrors apps/web/src/lib/input.ts)
// ---------------------------------------------------------------------------

function validateStrictDomain(raw: string): string {
  const lower = raw.toLowerCase();
  const strippedDot = lower.endsWith(".") ? lower.slice(0, -1) : lower;
  if (!strippedDot || strippedDot.endsWith(".") || strippedDot.length > 253) {
    return "";
  }
  const labels = strippedDot.split(".");
  if (labels.length < 2) return "";
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i] ?? "";
    if (!DOMAIN_LABEL_RE.test(label)) return "";
  }
  if (IPV4_RE.test(strippedDot)) return "";
  const tld = labels[labels.length - 1] ?? "";
  if (/^\d+$/.test(tld)) return "";
  return strippedDot;
}

function stripOptionalPort(authority: string): string | null {
  const portMatch = authority.match(/:(\d+)$/);
  if (!portMatch) {
    return authority.includes(":") ? null : authority;
  }
  const portNum = Number(portMatch[1]);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return null;
  }
  const host = authority.slice(0, authority.length - portMatch[0].length);
  if (!host || host.includes(":")) return null;
  return host;
}

/**
 * Normalize a company domain or website URL to a clean bare domain.
 *
 * Examples:
 * - `https://www.acme.io/about?utm=x` -> `acme.io`
 * - `WWW.ACME.IO.` -> `acme.io`
 * - `acme.io:443/team#sales` -> `acme.io`
 * - Invalid inputs (emails, IPs, localhost, ftp://, userinfo) -> `""`
 */
export function normalizeDomain(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(INVISIBLE_EDGE_RE, "").trim();
  if (
    !cleaned ||
    cleaned.length > 1024 ||
    CONTROL_CHAR_RE.test(cleaned) ||
    /[\r\n\t]/.test(cleaned) ||
    cleaned.includes("\\") ||
    cleaned.startsWith("//")
  ) {
    return "";
  }

  let authority: string;
  const schemeIdx = cleaned.indexOf("://");
  if (schemeIdx !== -1) {
    if (!/^https?:\/\//i.test(cleaned)) return "";
    authority = cleaned.slice(schemeIdx + 3).split(/[/?#]/, 1)[0] ?? "";
  } else {
    authority = cleaned.split(/[/?#]/, 1)[0] ?? "";
  }

  if (!authority || /\s/.test(authority) || authority.includes("@")) {
    return "";
  }

  const host = stripOptionalPort(authority);
  if (!host) return "";

  const lowered = host.toLowerCase();
  const withoutTrailingDot = lowered.endsWith(".") ? lowered.slice(0, -1) : lowered;
  if (!withoutTrailingDot || withoutTrailingDot.endsWith(".")) {
    return "";
  }

  const labels = withoutTrailingDot.split(".");
  const strippedWww =
    labels.length >= 3 && labels[0] === "www"
      ? labels.slice(1).join(".")
      : withoutTrailingDot;

  return validateStrictDomain(strippedWww);
}

export function isValidDomain(raw: unknown): boolean {
  return normalizeDomain(raw).length > 0;
}

// ---------------------------------------------------------------------------
// Email syntax normalization & basic validation
// ---------------------------------------------------------------------------

/**
 * Normalize and validate an email address for InboxFound verification.
 * Returns normalized lowercase email, or `""` when syntactically invalid.
 */
export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(INVISIBLE_EDGE_RE, "").trim();
  if (
    !cleaned ||
    cleaned.length > 254 ||
    CONTROL_CHAR_RE.test(cleaned) ||
    /[\s]/.test(cleaned)
  ) {
    return "";
  }

  const parts = cleaned.split("@");
  if (parts.length !== 2) return "";

  const local = parts[0] ?? "";
  const domainRaw = parts[1] ?? "";
  if (
    !local ||
    !EMAIL_LOCAL_RE.test(local) ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..")
  ) {
    return "";
  }

  const domain = validateStrictDomain(domainRaw);
  if (!domain) return "";

  const normalized = `${local.toLowerCase()}@${domain}`;
  return normalized.length <= 254 ? normalized : "";
}

export function isValidEmail(raw: unknown): boolean {
  return normalizeEmail(raw).length > 0;
}

// ---------------------------------------------------------------------------
// Name normalization (full name OR split first + last name)
// ---------------------------------------------------------------------------

function cleanTextFragment(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  if (raw.length > maxLen || CONTROL_CHAR_RE.test(raw)) return "";
  return raw.replace(INVISIBLE_EDGE_RE, "").replace(/\s+/g, " ").trim();
}

export function normalizeFullName(raw: unknown): string {
  const cleaned = cleanTextFragment(raw, 160);
  return cleaned.length >= 2 && cleaned.length <= 160 ? cleaned : "";
}

export function normalizeSplitName(
  firstName: unknown,
  lastName: unknown,
): { firstName: string; lastName: string; fullName: string } | null {
  const first = cleanTextFragment(firstName, 80);
  const last = cleanTextFragment(lastName, 80);
  if (!first || !last) return null;
  const fullName = `${first} ${last}`;
  if (fullName.length < 2 || fullName.length > 160) return null;
  return { firstName: first, lastName: last, fullName };
}

export function normalizePersonName(input: {
  name?: unknown;
  firstName?: unknown;
  lastName?: unknown;
}): NormalizedPersonName | null {
  const hasSplit =
    input.firstName !== undefined || input.lastName !== undefined;
  if (hasSplit) {
    const split = normalizeSplitName(input.firstName, input.lastName);
    if (!split) return null;
    return {
      mode: "split",
      name: split.fullName,
      firstName: split.firstName,
      lastName: split.lastName,
    };
  }
  const full = normalizeFullName(input.name);
  if (!full) return null;
  return { mode: "full", name: full };
}

/**
 * Build an exact InboxFound `/api/v1/find` request payload.
 * Never mixes `name` with `first_name`/`last_name` (which the API rejects with 400).
 */
export function buildFindJobInput(input: {
  name?: unknown;
  firstName?: unknown;
  lastName?: unknown;
  domain: unknown;
}): FindJobInput | null {
  const domain = normalizeDomain(input.domain);
  if (!domain) return null;
  const person = normalizePersonName(input);
  if (!person) return null;
  if (person.mode === "split" && person.firstName && person.lastName) {
    return {
      first_name: person.firstName,
      last_name: person.lastName,
      domain,
    };
  }
  return {
    name: person.name,
    domain,
  };
}

// ---------------------------------------------------------------------------
// Catch-All Rescue status detector
// ---------------------------------------------------------------------------

/**
 * Returns true if an upstream verifier's status cell represents an unresolved,
 * risky, unknown, or catch-all email that should be rescued by InboxFound.
 *
 * Returns false for already-decided statuses (`valid`, `invalid`, `deliverable`,
 * `undeliverable`, etc.) and blank cells so Catch-All Rescue skips them at $0.00.
 */
export function isCatchAllRescueStatus(rawStatus: unknown): boolean {
  if (typeof rawStatus !== "string") return false;
  const cleaned = rawStatus
    .replace(INVISIBLE_EDGE_RE, "")
    .trim()
    .toLowerCase();
  if (!cleaned) return false;
  if (CATCH_ALL_RESCUE_SET.has(cleaned)) return true;
  const underscored = cleaned.replace(/\s+/g, "_");
  return CATCH_ALL_RESCUE_SET.has(underscored);
}

// ---------------------------------------------------------------------------
// Batch chunking, deterministic deduplication & fanout
// ---------------------------------------------------------------------------

export function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new RangeError("chunkSize must be a positive integer");
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Deduplicate batch items deterministically, preserving first-seen order and
 * recording every original index for exact result fanout.
 */
export function deduplicateBatch<T>(
  items: readonly T[],
  keyFn: (item: T) => string,
): DeduplicatedBatch<T> {
  const byKey = new Map<string, DeduplicatedEntry<T>>();
  const unique: DeduplicatedEntry<T>[] = [];
  let duplicateCount = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i] as T;
    const key = keyFn(item);
    const existing = byKey.get(key);
    if (existing) {
      existing.indices.push(i);
      duplicateCount++;
    } else {
      const entry: DeduplicatedEntry<T> = { key, item, indices: [i] };
      byKey.set(key, entry);
      unique.push(entry);
    }
  }

  return { unique, duplicateCount };
}

/**
 * Fan out deduplicated results back onto every original batch index.
 */
export function fanoutResults<T, R>(
  batch: DeduplicatedBatch<T>,
  totalCount: number,
  resultsByKey: ReadonlyMap<string, R> | Record<string, R>,
): Array<R | undefined> {
  const out = new Array<R | undefined>(totalCount);
  const isMap = resultsByKey instanceof Map;

  for (let i = 0; i < batch.unique.length; i++) {
    const entry = batch.unique[i]!;
    const result = isMap
      ? (resultsByKey as ReadonlyMap<string, R>).get(entry.key)
      : (resultsByKey as Record<string, R>)[entry.key];
    for (let j = 0; j < entry.indices.length; j++) {
      const idx = entry.indices[j]!;
      if (idx >= 0 && idx < totalCount) {
        out[idx] = result;
      }
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Deterministic CacheService & Batch Idempotency key builders
// ---------------------------------------------------------------------------

/**
 * Build a deterministic Apps Script CacheService key strictly bounded to <= 250 chars.
 */
export function buildCacheKey(
  operation: string,
  parts: readonly unknown[],
): string {
  const safePrefix =
    String(operation || "op")
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 24) || "op";
  const canonical = parts
    .map((p) => String(p ?? "").replace(INVISIBLE_EDGE_RE, "").trim().toLowerCase())
    .join("\u001f");
  const digest = sha256Hex(`${safePrefix}\u001e${canonical}`);
  const key = `if_v1_${safePrefix}_${digest}`;
  return key.length <= MAX_CACHE_KEY_LENGTH
    ? key
    : key.slice(0, MAX_CACHE_KEY_LENGTH);
}

/**
 * Build a deterministic batch item idempotency key conforming to
 * InboxFound's `^[a-zA-Z0-9_-]{16,100}$` constraint.
 */
export function buildBatchIdempotencyKey(
  operation: Operation,
  canonicalKey: string,
  utcDay?: string,
): string {
  const prefix = operation === "find" ? "gsf" : "gsv";
  const day =
    utcDay && /^\d{8}$/.test(utcDay)
      ? utcDay
      : new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const hash = sha256Hex(`${prefix}|${day}|${canonicalKey}`).slice(0, 32);
  return `${prefix}_${day}_${hash}`;
}

// ---------------------------------------------------------------------------
// API response, formatting & sheet header helpers
// ---------------------------------------------------------------------------

export function isValidApiKeyFormat(raw: unknown): boolean {
  return typeof raw === "string" && API_KEY_RE.test(raw.trim());
}

export function maskApiKey(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length <= 10) return "ak_••••";
  return `${trimmed.slice(0, 10)}••••${trimmed.slice(-4)}`;
}

export function isTerminalExecutionState(state: unknown): boolean {
  return state === "complete" || state === "incomplete" || state === "review";
}

export function extractCustomFindValue(
  job: PublicJobLike | null | undefined,
): CustomFindExtraction {
  const execState = typeof job?.execution_state === "string" ? job.execution_state : "unknown";
  if (execState === "queued" || execState === "running") {
    return { value: "pending", cacheable: false, status: execState };
  }
  if (execState !== "complete") {
    return { value: "", cacheable: false, status: execState };
  }
  const result = job?.result;
  const status = typeof result?.status === "string" ? result.status : "unknown";
  const email = typeof result?.email === "string" ? result.email.trim() : "";
  if (status === "found" && email) {
    return { value: email, cacheable: true, status: "found" };
  }
  return { value: "", cacheable: true, status };
}

export function extractCustomVerifyValue(
  job: PublicJobLike | null | undefined,
): CustomVerifyExtraction {
  const execState = typeof job?.execution_state === "string" ? job.execution_state : "unknown";
  if (execState === "queued" || execState === "running") {
    return { value: "pending", cacheable: false };
  }
  if (execState !== "complete") {
    return { value: "unknown", cacheable: false };
  }
  const status = job?.result?.status;
  if (
    status === "valid" ||
    status === "invalid" ||
    status === "catch_all" ||
    status === "unknown"
  ) {
    return { value: status, cacheable: true };
  }
  return { value: "unknown", cacheable: true };
}

export function formatMicrosUsd(micros: number): string {
  const safe = Number.isFinite(micros) ? micros : 0;
  const sign = safe < 0 ? "-" : "";
  const abs = Math.abs(safe);
  const dollars = abs / 1_000_000;
  if (abs === 0) return "$0.00";
  if (abs % 10_000 === 0) {
    return `${sign}$${dollars.toFixed(2)}`;
  }
  const fixed = dollars.toFixed(4).replace(/0+$/, "");
  const parts = fixed.split(".");
  const frac = (parts[1] ?? "").padEnd(2, "0");
  return `${sign}$${parts[0]}.${frac}`;
}

export function formatRateCents(micros: number): string {
  const safe = Number.isFinite(micros) ? Math.max(0, micros) : 0;
  const centsVal = safe / 10_000;
  const str = Number.isInteger(centsVal)
    ? String(centsVal)
    : centsVal.toFixed(2).replace(/\.?0+$/, "");
  return `${str}¢`;
}

export function columnIndexToLetter(index: number): string {
  if (!Number.isInteger(index) || index < 1) return "";
  let n = index;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function detectSuggestedColumns(
  headers: readonly string[],
): SuggestedColumns {
  const norm = headers.map((h) =>
    String(h ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim(),
  );

  const findFirst = (patterns: readonly RegExp[]): number | null => {
    for (let p = 0; p < patterns.length; p++) {
      const re = patterns[p]!;
      for (let i = 0; i < norm.length; i++) {
        const label = norm[i] ?? "";
        if (!label || label.startsWith("inboxfound ")) continue;
        if (re.test(label)) return i + 1;
      }
    }
    return null;
  };

  return {
    nameCol: findFirst([
      /^full name$/,
      /^contact name$/,
      /^person name$/,
      /^lead name$/,
      /^name$/,
    ]),
    firstNameCol: findFirst([/^first name$/, /^firstname$/, /^first$/, /^given name$/]),
    lastNameCol: findFirst([/^last name$/, /^lastname$/, /^last$/, /^surname$/, /^family name$/]),
    domainCol: findFirst([
      /^company domain$/,
      /^domain$/,
      /^website$/,
      /^company website$/,
      /^company url$/,
      /^website url$/,
      /^url$/,
    ]),
    emailCol: findFirst([
      /^work email$/,
      /^email address$/,
      /^email$/,
      /^contact email$/,
    ]),
    statusCol: findFirst([
      /^verification status$/,
      /^email status$/,
      /^verify status$/,
      /^status$/,
      /^result$/,
      /^zb status$/,
      /^nb status$/,
      /^mv status$/,
    ]),
  };
}
