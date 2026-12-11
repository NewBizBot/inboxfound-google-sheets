import { describe, expect, it } from "vitest";
import {
  API_KEY_PROPERTY,
  BATCH_POLL_MAX,
  BATCH_SUBMIT_MAX,
  CACHE_TTL_SECONDS,
  CATCH_ALL_RESCUE_TOKENS,
  IDEMPOTENCY_KEY_RE,
  INBOXFOUND_API_BASE,
  MAX_CACHE_KEY_LENGTH,
  buildBatchIdempotencyKey,
  buildCacheKey,
  buildFindJobInput,
  chunkArray,
  columnIndexToLetter,
  deduplicateBatch,
  detectSuggestedColumns,
  extractCustomFindValue,
  extractCustomVerifyValue,
  fanoutResults,
  formatMicrosUsd,
  formatRateCents,
  isCatchAllRescueStatus,
  isTerminalExecutionState,
  isValidApiKeyFormat,
  isValidDomain,
  isValidEmail,
  maskApiKey,
  normalizeDomain,
  normalizeEmail,
  normalizeFullName,
  normalizePersonName,
  normalizeSplitName,
  sha256Hex,
} from "../src/core.js";

describe("API & runtime constants", () => {
  it("matches live InboxFound API contract bounds", () => {
    expect(INBOXFOUND_API_BASE).toBe("https://inboxfound.com/api/v1");
    expect(API_KEY_PROPERTY).toBe("INBOXFOUND_API_KEY");
    expect(CACHE_TTL_SECONDS).toBe(21_600);
    expect(MAX_CACHE_KEY_LENGTH).toBe(250);
    expect(BATCH_SUBMIT_MAX).toBe(1_000);
    expect(BATCH_POLL_MAX).toBe(20);
  });
});

describe("normalizeDomain & isValidDomain", () => {
  it("normalizes full URLs, paths, query strings, fragments, ports, and www prefixes", () => {
    expect(normalizeDomain("https://www.acme.io/about?utm=x")).toBe("acme.io");
    expect(normalizeDomain("http://WWW.ACME.IO/team#sales")).toBe("acme.io");
    expect(normalizeDomain("https://www.sub.acme.io:443/path?a=1&b=2")).toBe("sub.acme.io");
    expect(normalizeDomain("acme.io/about?ref=sheets")).toBe("acme.io");
    expect(normalizeDomain("  \u200bWWW.EXAMPLE.COM.\ufeff  ")).toBe("example.com");
    expect(normalizeDomain("example.co.uk:8080/contact")).toBe("example.co.uk");
    expect(normalizeDomain("www.io")).toBe("www.io");
    expect(normalizeDomain("xn--bcher-kva.example")).toBe("xn--bcher-kva.example");
    expect(isValidDomain("https://www.acme.io/about?utm=x")).toBe(true);
  });

  it("rejects non-HTTP schemes, userinfo, emails, IPs, localhost, and malformed hosts", () => {
    const invalidInputs: unknown[] = [
      "",
      "   ",
      null,
      undefined,
      123,
      "localhost",
      "192.168.1.1",
      "http://127.0.0.1/test",
      "ftp://acme.io",
      "mailto:jane@acme.io",
      "javascript:alert(1)",
      "jane@acme.io",
      "https://user:pass@acme.io",
      "//acme.io",
      "acme.io\\about",
      "acme.io..",
      "-acme.io",
      "acme-.io",
      "acme.123",
      "acme.io:99999",
      "acme.io:0",
      "acme.io\nfoo",
      "a".repeat(255) + ".com",
    ];
    for (const bad of invalidInputs) {
      expect(normalizeDomain(bad), `expected invalid: ${String(bad)}`).toBe("");
      expect(isValidDomain(bad)).toBe(false);
    }
  });
});

describe("normalizeEmail & isValidEmail", () => {
  it("normalizes valid work emails to lowercase and trims edge whitespace", () => {
    expect(normalizeEmail("  Jane.Doe@ACME.IO  ")).toBe("jane.doe@acme.io");
    expect(normalizeEmail("  jane@acme.io\n")).toBe("jane@acme.io");
    expect(normalizeEmail("\ufeffjane+sales@sub.acme.io\u200b")).toBe("jane+sales@sub.acme.io");
    expect(normalizeEmail("a_b-c.1@example.co.uk.")).toBe("a_b-c.1@example.co.uk");
    expect(isValidEmail("Jane.Doe@ACME.IO")).toBe(true);
  });

  it("rejects malformed email syntax", () => {
    const invalidEmails: unknown[] = [
      "",
      "   ",
      null,
      undefined,
      "not-an-email",
      "@acme.io",
      "jane@",
      "jane@@acme.io",
      "jane doe@acme.io",
      ".jane@acme.io",
      "jane.@acme.io",
      "jane..doe@acme.io",
      "jane@localhost",
      "jane@127.0.0.1",
      "mailto:jane@acme.io",
      "jane@acme.123",
      "a".repeat(65) + "@acme.io",
      "jane@" + "a".repeat(250) + ".com",
      "jane\n@acme.io",
      "jane@ac\nme.io",
      "jane\u0000@acme.io",
    ];
    for (const bad of invalidEmails) {
      expect(normalizeEmail(bad), `expected invalid email: ${String(bad)}`).toBe("");
      expect(isValidEmail(bad)).toBe(false);
    }
  });
});

describe("name normalization & buildFindJobInput", () => {
  it("normalizes full names and split first/last names", () => {
    expect(normalizeFullName("  Jane   Q.   Doe \ufeff")).toBe("Jane Q. Doe");
    expect(normalizeFullName("J")).toBe("");
    expect(normalizeFullName("Jane\u0007Doe")).toBe("");

    expect(normalizeSplitName("  Jane ", " Doe  ")).toEqual({
      firstName: "Jane",
      lastName: "Doe",
      fullName: "Jane Doe",
    });
    expect(normalizeSplitName("Jane", "")).toBeNull();
    expect(normalizeSplitName("", "Doe")).toBeNull();

    expect(normalizePersonName({ name: "  José   García " })).toEqual({
      mode: "full",
      name: "José García",
    });
    expect(normalizePersonName({ firstName: "Jane", lastName: "Doe" })).toEqual({
      mode: "split",
      name: "Jane Doe",
      firstName: "Jane",
      lastName: "Doe",
    });
  });

  it("builds exact API-compliant find payloads without mixing name and first_name/last_name", () => {
    const full = buildFindJobInput({
      name: "Jane Doe",
      domain: "https://www.acme.io/about?utm=x",
    });
    expect(full).toEqual({ name: "Jane Doe", domain: "acme.io" });
    expect(full && "first_name" in full).toBe(false);

    const split = buildFindJobInput({
      firstName: "Jane",
      lastName: "Doe",
      domain: "WWW.ACME.IO",
    });
    expect(split).toEqual({
      first_name: "Jane",
      last_name: "Doe",
      domain: "acme.io",
    });
    expect(split && "name" in split).toBe(false);

    expect(buildFindJobInput({ name: "Jane Doe", domain: "localhost" })).toBeNull();
    expect(buildFindJobInput({ firstName: "Jane", lastName: "", domain: "acme.io" })).toBeNull();
  });
});

describe("isCatchAllRescueStatus", () => {
  it("matches all 14 Catch-All Rescue status tokens case-insensitively and with whitespace variants", () => {
    expect(CATCH_ALL_RESCUE_TOKENS).toHaveLength(14);
    for (const token of CATCH_ALL_RESCUE_TOKENS) {
      expect(isCatchAllRescueStatus(token), token).toBe(true);
      expect(isCatchAllRescueStatus(token.toUpperCase()), token.toUpperCase()).toBe(true);
      expect(isCatchAllRescueStatus(`  ${token}  `), `padded ${token}`).toBe(true);
    }
    expect(isCatchAllRescueStatus("Catch All")).toBe(true);
    expect(isCatchAllRescueStatus("Accept  All")).toBe(true);
    expect(isCatchAllRescueStatus("\ufeffRisky\u200b")).toBe(true);
  });

  it("returns false for already-decided statuses and blank/non-string values", () => {
    const decided: unknown[] = [
      "valid",
      "VALID",
      "invalid",
      "INVALID",
      "deliverable",
      "undeliverable",
      "safe",
      "ok",
      "bad",
      "bounced",
      "disposable",
      "spamtrap",
      "not_catch_all",
      "",
      "   ",
      null,
      undefined,
      42,
      true,
    ];
    for (const val of decided) {
      expect(isCatchAllRescueStatus(val), `expected false: ${String(val)}`).toBe(false);
    }
  });
});

describe("batch chunking, deduplication & fanout", () => {
  it("chunks arrays cleanly and rejects non-positive chunk sizes", () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkArray([], 20)).toEqual([]);
    expect(chunkArray(["a", "b"], 20)).toEqual([["a", "b"]]);
    expect(() => chunkArray([1, 2], 0)).toThrow(RangeError);
    expect(() => chunkArray([1, 2], -5)).toThrow(RangeError);
    expect(() => chunkArray([1, 2], 1.5)).toThrow(RangeError);
  });

  it("deduplicates deterministically preserving first-seen order and fans out results", () => {
    const items = [
      { row: 2, email: "a@acme.io" },
      { row: 3, email: "b@acme.io" },
      { row: 4, email: "a@acme.io" },
      { row: 5, email: "c@acme.io" },
      { row: 6, email: "b@acme.io" },
      { row: 7, email: "a@acme.io" },
    ];
    const batch = deduplicateBatch(items, (x) => x.email);
    expect(batch.duplicateCount).toBe(3);
    expect(batch.unique.map((u) => u.key)).toEqual([
      "a@acme.io",
      "b@acme.io",
      "c@acme.io",
    ]);
    expect(batch.unique[0]?.indices).toEqual([0, 2, 5]);
    expect(batch.unique[1]?.indices).toEqual([1, 4]);
    expect(batch.unique[2]?.indices).toEqual([3]);

    const fanned = fanoutResults(batch, items.length, {
      "a@acme.io": "valid",
      "b@acme.io": "invalid",
      "c@acme.io": "catch_all",
    });
    expect(fanned).toEqual([
      "valid",
      "invalid",
      "valid",
      "catch_all",
      "invalid",
      "valid",
    ]);

    const fannedFromMap = fanoutResults(
      batch,
      items.length,
      new Map([
        ["a@acme.io", 1],
        ["b@acme.io", 2],
      ]),
    );
    expect(fannedFromMap).toEqual([1, 2, 1, undefined, 2, 1]);
  });
});

describe("SHA-256, deterministic cache keys & batch idempotency keys", () => {
  it("matches NIST FIPS 180-4 SHA-256 test vectors including UTF-8", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    ).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    expect(sha256Hex("José García")).toBe(
      "978edf99a5ad71c48bebe7c1b4bbc00dbd9f13347431a8c8665e11f03dd034a0",
    );
  });

  it("builds deterministic CacheService keys strictly <= 250 chars", () => {
    const k1 = buildCacheKey("find", ["Jane Doe", "acme.io"]);
    const k2 = buildCacheKey("find", ["  jane doe ", "ACME.IO"]);
    const k3 = buildCacheKey("verify", ["jane@acme.io"]);
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1.length).toBeLessThanOrEqual(MAX_CACHE_KEY_LENGTH);

    const huge = buildCacheKey("super_long_prefix_" + "x".repeat(300), [
      "a".repeat(5000),
      "b".repeat(5000),
    ]);
    expect(huge.length).toBeLessThanOrEqual(MAX_CACHE_KEY_LENGTH);
    expect(huge).toMatch(/^[a-z0-9_-]+$/);
  });

  it("builds deterministic batch idempotency keys matching server regex", () => {
    const fKey = buildBatchIdempotencyKey("find", "jane doe|acme.io", "20261211");
    const vKey = buildBatchIdempotencyKey("verify", "jane@acme.io", "20261211");
    expect(fKey).toBe(buildBatchIdempotencyKey("find", "jane doe|acme.io", "20261211"));
    expect(fKey).not.toBe(buildBatchIdempotencyKey("find", "jane doe|acme.io", "20261212"));
    expect(IDEMPOTENCY_KEY_RE.test(fKey)).toBe(true);
    expect(IDEMPOTENCY_KEY_RE.test(vKey)).toBe(true);
    expect(fKey.startsWith("gsf_20261211_")).toBe(true);
    expect(vKey.startsWith("gsv_20261211_")).toBe(true);
  });
});

describe("API extraction, formatting & sheet header detection", () => {
  it("validates and masks API key format", () => {
    const fakeKey = "ak_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
    expect(isValidApiKeyFormat(fakeKey)).toBe(true);
    expect(isValidApiKeyFormat("sk_invalid")).toBe(false);
    expect(isValidApiKeyFormat("ak_short")).toBe(false);
    expect(maskApiKey(fakeKey)).toBe("ak_a1B2c3D••••k1L2");
  });

  it("extracts custom function values and cacheability correctly", () => {
    expect(isTerminalExecutionState("complete")).toBe(true);
    expect(isTerminalExecutionState("incomplete")).toBe(true);
    expect(isTerminalExecutionState("review")).toBe(true);
    expect(isTerminalExecutionState("queued")).toBe(false);
    expect(isTerminalExecutionState("running")).toBe(false);

    expect(
      extractCustomFindValue({
        execution_state: "complete",
        result: { status: "found", email: "jane@acme.io" },
      }),
    ).toEqual({ value: "jane@acme.io", cacheable: true, status: "found" });

    expect(
      extractCustomFindValue({
        execution_state: "complete",
        result: { status: "not_found", email: null },
      }),
    ).toEqual({ value: "", cacheable: true, status: "not_found" });

    expect(
      extractCustomFindValue({
        execution_state: "running",
        result: null,
      }),
    ).toEqual({ value: "pending", cacheable: false, status: "running" });

    expect(
      extractCustomVerifyValue({
        execution_state: "complete",
        result: { status: "valid" },
      }),
    ).toEqual({ value: "valid", cacheable: true });

    expect(
      extractCustomVerifyValue({
        execution_state: "complete",
        result: { status: "catch_all" },
      }),
    ).toEqual({ value: "catch_all", cacheable: true });

    expect(
      extractCustomVerifyValue({
        execution_state: "queued",
        result: null,
      }),
    ).toEqual({ value: "pending", cacheable: false });
  });

  it("formats microdollars, cent rates, column letters, and suggests sheet columns", () => {
    expect(formatMicrosUsd(0)).toBe("$0.00");
    expect(formatMicrosUsd(4_000_000)).toBe("$4.00");
    expect(formatMicrosUsd(10_000)).toBe("$0.01");
    expect(formatMicrosUsd(5_000)).toBe("$0.005");
    expect(formatMicrosUsd(2_500)).toBe("$0.0025");

    expect(formatRateCents(10_000)).toBe("1¢");
    expect(formatRateCents(8_000)).toBe("0.8¢");
    expect(formatRateCents(5_000)).toBe("0.5¢");

    expect(columnIndexToLetter(1)).toBe("A");
    expect(columnIndexToLetter(26)).toBe("Z");
    expect(columnIndexToLetter(27)).toBe("AA");
    expect(columnIndexToLetter(52)).toBe("AZ");

    expect(
      detectSuggestedColumns([
        "First Name",
        "Last Name",
        "Company Website",
        "Work Email",
        "Verification Status",
        "InboxFound Status",
      ]),
    ).toEqual({
      nameCol: null,
      firstNameCol: 1,
      lastNameCol: 2,
      domainCol: 3,
      emailCol: 4,
      statusCol: 5,
    });
  });
});
