import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderEmbeddedCore } from "../scripts/build-gas.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const APPS_SCRIPT_JSON = path.join(ROOT, "gas", "appsscript.json");
const CODE_GS = path.join(ROOT, "gas", "Code.gs");
const SIDEBAR_HTML = path.join(ROOT, "gas", "Sidebar.html");
const CORE_TS = path.join(ROOT, "src", "core.ts");

// Synthetic non-live test token matching /^ak_[A-Za-z0-9_-]{20,512}$/
const TEST_API_KEY = "ak_00000000000000000000testkey";

interface MockFetchCall {
  url: string;
  options: Record<string, unknown>;
}

function createMockSheet(name: string, initialRows: unknown[][]) {
  const grid: unknown[][] = initialRows.map((row) => [...row]);

  const ensureSize = (rows: number, cols: number) => {
    while (grid.length < rows) grid.push([]);
    for (let r = 0; r < grid.length; r++) {
      while (grid[r]!.length < cols) grid[r]!.push("");
    }
  };

  return {
    grid,
    getName: () => name,
    getLastRow: () => grid.length,
    getLastColumn: () =>
      grid.reduce((max, row) => Math.max(max, row.length), 0),
    getRange(row: number, col: number, numRows: number, numCols: number) {
      return {
        getDisplayValues() {
          const out: string[][] = [];
          for (let r = 0; r < numRows; r++) {
            const line: string[] = [];
            for (let c = 0; c < numCols; c++) {
              const val = grid[row - 1 + r]?.[col - 1 + c];
              line.push(val === undefined || val === null ? "" : String(val));
            }
            out.push(line);
          }
          return out;
        },
        setValues(values: unknown[][]) {
          ensureSize(row - 1 + numRows, col - 1 + numCols);
          for (let r = 0; r < values.length; r++) {
            for (let c = 0; c < (values[r]?.length ?? 0); c++) {
              grid[row - 1 + r]![col - 1 + c] = values[r]![c];
            }
          }
          return this;
        },
        setFontWeight() {
          return this;
        },
        setBackground() {
          return this;
        },
        setFontColor() {
          return this;
        },
      };
    },
  };
}

function loadGasSandbox(opts: {
  sheetRows?: unknown[][];
  apiKey?: string;
  fetchHandler?: (
    url: string,
    options: Record<string, unknown>,
  ) => { status: number; body: unknown; headers?: Record<string, string> };
}) {
  const code = fs.readFileSync(CODE_GS, "utf8");
  const props = new Map<string, string>();
  if (opts.apiKey) props.set("INBOXFOUND_API_KEY", opts.apiKey);

  const cacheStore = new Map<string, { value: string; ttl: number }>();
  const fetchCalls: MockFetchCall[] = [];
  const menuItems: Array<{ type: string; label?: string; fn?: string }> = [];
  let menuTitle = "";
  let flushCount = 0;
  let sleepCount = 0;
  let sidebarTitle = "";

  const sheet = createMockSheet("Leads", opts.sheetRows ?? [["Name", "Domain"]]);

  const mockUi = {
    Button: { OK: "OK", CANCEL: "CANCEL" },
    ButtonSet: { OK: "OK", OK_CANCEL: "OK_CANCEL" },
    createMenu(title: string) {
      menuTitle = title;
      const builder = {
        addItem(label: string, fn: string) {
          menuItems.push({ type: "item", label, fn });
          return builder;
        },
        addSeparator() {
          menuItems.push({ type: "separator" });
          return builder;
        },
        addToUi() {
          return builder;
        },
      };
      return builder;
    },
    showSidebar(htmlOutput: { title: string }) {
      sidebarTitle = htmlOutput.title;
    },
    alert() {},
    prompt() {
      return { getSelectedButton: () => "CANCEL", getResponseText: () => "" };
    },
  };

  const globals = {
    SpreadsheetApp: {
      getUi: () => mockUi,
      getActiveSpreadsheet: () => ({
        getActiveSheet: () => sheet,
        getSheetByName: (n: string) => (n === sheet.getName() ? sheet : null),
      }),
      flush: () => {
        flushCount++;
      },
    },
    HtmlService: {
      createHtmlOutputFromFile: (name: string) => ({
        file: name,
        title: "",
        setTitle(t: string) {
          this.title = t;
          return this;
        },
      }),
    },
    PropertiesService: {
      getUserProperties: () => ({
        getProperty: (k: string) => props.get(k) ?? null,
        setProperty: (k: string, v: string) => {
          props.set(k, v);
        },
        deleteProperty: (k: string) => {
          props.delete(k);
        },
      }),
    },
    CacheService: {
      getUserCache: () => ({
        get: (k: string) => cacheStore.get(k)?.value ?? null,
        put: (k: string, v: string, ttl: number) => {
          cacheStore.set(k, { value: v, ttl });
        },
      }),
      getDocumentCache: () => null,
      getScriptCache: () => null,
    },
    UrlFetchApp: {
      fetch: (url: string, options: Record<string, unknown>) => {
        fetchCalls.push({ url, options });
        const reply = opts.fetchHandler
          ? opts.fetchHandler(url, options)
          : { status: 500, body: { error: "unhandled_mock" } };
        return {
          getResponseCode: () => reply.status,
          getContentText: () =>
            typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
          getAllHeaders: () => reply.headers ?? {},
        };
      },
    },
    Utilities: {
      sleep: () => {
        sleepCount++;
      },
    },
  };

  const factory = new Function(
    ...Object.keys(globals),
    `${code}\nreturn {
      onInstall,
      onOpen,
      openInboxFoundSidebar,
      INBOXFOUND_FIND,
      INBOXFOUND_VERIFY,
      saveApiKey,
      getAccountSummary,
      getActiveSheetHeaders,
      runBulkFind,
      runBulkVerify
    };`,
  );

  const api = factory(...Object.values(globals));
  return {
    api,
    sheet,
    props,
    cacheStore,
    fetchCalls,
    getMenu: () => ({ title: menuTitle, items: menuItems }),
    getFlushCount: () => flushCount,
    getSleepCount: () => sleepCount,
    getSidebarTitle: () => sidebarTitle,
  };
}

describe("gas/appsscript.json manifest validation", () => {
  it("declares V8 runtime, exact least-privilege scopes, urlFetchWhitelist, and addOns metadata", () => {
    const manifest = JSON.parse(fs.readFileSync(APPS_SCRIPT_JSON, "utf8")) as {
      runtimeVersion: string;
      oauthScopes: string[];
      urlFetchWhitelist: string[];
      addOns: {
        common: {
          name: string;
          logoUrl: string;
          layoutProperties: { primaryColor: string; secondaryColor: string };
        };
        sheets: Record<string, unknown>;
      };
    };

    expect(manifest.runtimeVersion).toBe("V8");
    expect(manifest.oauthScopes).toEqual([
      "https://www.googleapis.com/auth/spreadsheets.currentonly",
      "https://www.googleapis.com/auth/script.external_request",
      "https://www.googleapis.com/auth/script.container.ui",
    ]);
    expect(manifest.oauthScopes).not.toContain(
      "https://www.googleapis.com/auth/spreadsheets",
    );
    expect(manifest.urlFetchWhitelist).toEqual(["https://inboxfound.com/"]);
    expect(manifest.addOns.common.name).toBe("InboxFound");
    expect(manifest.addOns.common.logoUrl).toMatch(/^https:\/\/inboxfound\.com\//);
    expect(manifest.addOns.common.layoutProperties.primaryColor).toBe("#141312");
    expect(manifest.addOns.common.layoutProperties.secondaryColor).toBe("#f35c22");
    expect(manifest.addOns.sheets).toBeDefined();
  });
});

describe("gas/Code.gs syntax, parity & Apps Script compatibility", () => {
  it("parses cleanly with new Function and stays in sync with src/core.ts", () => {
    const code = fs.readFileSync(CODE_GS, "utf8");
    expect(() => new Function(code)).not.toThrow();
    expect(code).toContain("@OnlyCurrentDoc");

    const coreSource = fs.readFileSync(CORE_TS, "utf8");
    const expectedBlock = renderEmbeddedCore(coreSource);
    expect(code).toContain(expectedBlock);

    // Zero Node-only globals in GAS V8 executable code
    const codeNoComments = code
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(codeNoComments).not.toMatch(/\bnew\s+URL\s*\(/);
    expect(codeNoComments).not.toMatch(/\brequire\s*\(/);
    expect(codeNoComments).not.toMatch(/\bprocess\.env\b/);
    expect(codeNoComments).not.toMatch(/\bnew\s+TextEncoder\b/);
    expect(codeNoComments).not.toMatch(/\bcrypto\.subtle\b/);
  });

  it("registers the exact InboxFound menu on onOpen and opens the Sidebar", () => {
    const env = loadGasSandbox({});
    env.api.onOpen({});
    const menu = env.getMenu();
    expect(menu.title).toBe("InboxFound");
    expect(menu.items.filter((i) => i.type === "item")).toEqual([
      { type: "item", label: "Open Bulk Sidebar", fn: "openInboxFoundSidebar" },
      { type: "item", label: "Set API Key", fn: "promptSetApiKey" },
      { type: "item", label: "Check Balance", fn: "showAccountBalanceDialog" },
    ]);

    env.api.openInboxFoundSidebar();
    expect(env.getSidebarTitle()).toBe("InboxFound");
  });

  it("verifies and saves API keys via GET /api/v1/account without leaking raw key", () => {
    const env = loadGasSandbox({
      fetchHandler: (url, options) => {
        expect(url).toBe("https://inboxfound.com/api/v1/account");
        expect(options.method).toBe("get");
        const headers = options.headers as Record<string, string>;
        expect(headers.Authorization).toBe(`Bearer ${TEST_API_KEY}`);
        return {
          status: 200,
          body: {
            id: "acct_demo",
            currency: "USD",
            availableMicros: 4_000_000,
            purchasedMicros: 4_000_000,
            reservedMicros: 0,
            estimates: { finds: 400, verifies: 800 },
            rates: { findMicros: 10_000, verifyMicros: 5_000, findChargingEnabled: true },
            scopes: ["find", "verify"],
            autoTopUpEnabled: false,
            checkedAt: "2026-12-11T00:00:00Z",
          },
        };
      },
    });

    expect(env.api.getAccountSummary()).toEqual({
      configured: false,
      keyMask: null,
      account: null,
    });

    expect(() => env.api.saveApiKey("invalid_key")).toThrow(/Invalid API key format/);

    const saved = env.api.saveApiKey(TEST_API_KEY);
    expect(saved.ok).toBe(true);
    expect(saved.configured).toBe(true);
    expect(saved.keyMask).not.toBe(TEST_API_KEY);
    expect(saved.account.availableFormatted).toBe("$4.00");
    expect(saved.account.findRateLabel).toBe("1¢");
    expect(saved.account.verifyRateLabel).toBe("0.5¢");
    expect(env.props.get("INBOXFOUND_API_KEY")).toBe(TEST_API_KEY);

    const summary = env.api.getAccountSummary();
    expect(summary.configured).toBe(true);
    expect(summary.account.estimates).toEqual({ finds: 400, verifies: 800 });

    const cleared = env.api.saveApiKey("");
    expect(cleared.cleared).toBe(true);
    expect(env.props.has("INBOXFOUND_API_KEY")).toBe(false);
  });

  it("executes INBOXFOUND_FIND with URL normalization and 6h CacheService memoization", () => {
    let calls = 0;
    const env = loadGasSandbox({
      apiKey: TEST_API_KEY,
      fetchHandler: (url, options) => {
        calls++;
        expect(url).toBe("https://inboxfound.com/api/v1/find?wait=true");
        const payload = JSON.parse(String(options.payload));
        if (payload.name === "Jane Doe") {
          expect(payload).toEqual({ name: "Jane Doe", domain: "acme.io" });
          return {
            status: 200,
            body: {
              id: "11111111-1111-1111-1111-111111111111",
              operation: "find",
              execution_state: "complete",
              billing: "charged",
              charged_micros: 10_000,
              rate_micros: 10_000,
              result: {
                operation: "find",
                email: "jane@acme.io",
                status: "found",
                reason: "qualified",
                confidence: "high",
                mailbox: "valid",
              },
            },
          };
        }
        return {
          status: 200,
          body: {
            id: "22222222-2222-2222-2222-222222222222",
            operation: "find",
            execution_state: "complete",
            billing: "released",
            charged_micros: 0,
            rate_micros: 10_000,
            result: {
              operation: "find",
              email: null,
              status: "not_found",
              reason: "all_rejected",
              confidence: null,
              mailbox: "unknown",
            },
          },
        };
      },
    });

    expect(
      env.api.INBOXFOUND_FIND("Jane Doe", "https://www.acme.io/about?utm=x"),
    ).toBe("jane@acme.io");
    // Second call hits 6h cache with zero extra HTTP requests
    expect(env.api.INBOXFOUND_FIND("  jane doe ", "ACME.IO")).toBe("jane@acme.io");
    expect(calls).toBe(1);

    // Miss returns "" and is cached as empty miss (21600s TTL)
    expect(env.api.INBOXFOUND_FIND("Ghost Person", "acme.io")).toBe("");
    expect(env.api.INBOXFOUND_FIND("Ghost Person", "acme.io")).toBe("");
    expect(calls).toBe(2);

    const cachedEntries = [...env.cacheStore.values()];
    expect(cachedEntries.every((c) => c.ttl === 21_600)).toBe(true);

    // Blank / invalid domain returns "" without calling API
    expect(env.api.INBOXFOUND_FIND("", "acme.io")).toBe("");
    expect(env.api.INBOXFOUND_FIND("Jane Doe", "localhost")).toBe("");
    expect(calls).toBe(2);
  });

  it("executes INBOXFOUND_VERIFY with 6h caching and syntax guard", () => {
    let calls = 0;
    const env = loadGasSandbox({
      apiKey: TEST_API_KEY,
      fetchHandler: (url, options) => {
        calls++;
        expect(url).toBe("https://inboxfound.com/api/v1/verify?wait=true");
        const payload = JSON.parse(String(options.payload));
        expect(payload).toEqual({ email: "jane@acme.io" });
        return {
          status: 200,
          body: {
            id: "33333333-3333-3333-3333-333333333333",
            operation: "verify",
            execution_state: "complete",
            billing: "charged",
            charged_micros: 5_000,
            rate_micros: 5_000,
            result: {
              operation: "verify",
              email: "jane@acme.io",
              status: "valid",
              reason: "profile_linked",
              catch_all: true,
            },
          },
        };
      },
    });

    expect(env.api.INBOXFOUND_VERIFY("")).toBe("");
    expect(env.api.INBOXFOUND_VERIFY("not-an-email")).toBe("invalid");
    expect(calls).toBe(0);

    expect(env.api.INBOXFOUND_VERIFY("  Jane@ACME.IO ")).toBe("valid");
    expect(env.api.INBOXFOUND_VERIFY("jane@acme.io")).toBe("valid");
    expect(calls).toBe(1);
  });

  it("runs runBulkFind with dedup, <=20 batch polling, capacity retry, and fanout", () => {
    // 25 rows including duplicates, invalid domain, and URL normalization
    const rows: unknown[][] = [["First Name", "Last Name", "Website"]];
    for (let i = 1; i <= 22; i++) {
      rows.push([`Person${i}`, `Test${i}`, `https://www.co${i}.example/about?utm=1`]);
    }
    // Duplicate of Person1
    rows.push(["Person1", "Test1", "co1.example"]);
    // Invalid domain row
    rows.push(["Bad", "Domain", "localhost"]);

    let capacityRejectOnce = true;
    const pollSizes: number[] = [];
    const jobState = new Map<string, { polls: number; email: string }>();
    let seq = 0;

    const env = loadGasSandbox({
      apiKey: TEST_API_KEY,
      sheetRows: rows,
      fetchHandler: (url, options) => {
        const body = JSON.parse(String(options.payload));
        if (url === "https://inboxfound.com/api/v1/find/batch") {
          const results = body.jobs.map(
            (jobReq: { key: string; first_name: string; last_name: string; domain: string }, idx: number) => {
              // Ensure split payload never sends `name`
              expect(jobReq.first_name).toBeTruthy();
              expect(jobReq.last_name).toBeTruthy();
              expect("name" in jobReq).toBe(false);

              if (capacityRejectOnce && idx === body.jobs.length - 1) {
                capacityRejectOnce = false;
                return {
                  key: jobReq.key,
                  name: `${jobReq.first_name} ${jobReq.last_name}`,
                  domain: jobReq.domain,
                  job: null,
                  error: "job_capacity_limit",
                };
              }
              const id = `00000000-0000-0000-0000-${String(++seq).padStart(12, "0")}`;
              const email = `${jobReq.first_name.toLowerCase()}@${jobReq.domain}`;
              jobState.set(id, { polls: 0, email });
              return {
                key: jobReq.key,
                name: `${jobReq.first_name} ${jobReq.last_name}`,
                domain: jobReq.domain,
                job: {
                  id,
                  operation: "find",
                  execution_state: "queued",
                  billing: "reserved",
                  charged_micros: 0,
                  rate_micros: 10_000,
                  result: null,
                },
                error: null,
              };
            },
          );
          return { status: 202, body: { results } };
        }

        if (url === "https://inboxfound.com/api/v1/jobs/batch") {
          const ids: string[] = body.ids;
          pollSizes.push(ids.length);
          expect(ids.length).toBeGreaterThan(0);
          expect(ids.length).toBeLessThanOrEqual(20);
          const jobs = ids.map((id) => {
            const st = jobState.get(id)!;
            st.polls++;
            const isMiss = st.email.startsWith("person22@");
            return {
              id,
              operation: "find",
              execution_state: "complete",
              billing: isMiss ? "released" : "charged",
              charged_micros: isMiss ? 0 : 10_000,
              rate_micros: 10_000,
              result: isMiss
                ? {
                    operation: "find",
                    email: null,
                    status: "not_found",
                    reason: "all_rejected",
                    confidence: null,
                    mailbox: "unknown",
                  }
                : {
                    operation: "find",
                    email: st.email,
                    status: "found",
                    reason: "qualified",
                    confidence: "high",
                    mailbox: "valid",
                  },
            };
          });
          return { status: 200, body: { jobs } };
        }

        return { status: 404, body: { error: "not_found" } };
      },
    });

    const out = env.api.runBulkFind({
      nameMode: "split",
      firstNameCol: 1,
      lastNameCol: 2,
      domainCol: 3,
      timeBudgetMs: 60_000,
    });

    expect(out.done).toBe(true);
    expect(out.stats.totalRows).toBe(24);
    expect(out.stats.uniqueJobs).toBe(22);
    expect(out.stats.deduplicatedRows).toBe(1);
    expect(out.stats.skippedInvalid).toBe(1);
    expect(out.stats.found).toBe(22); // 21 unique hits + 1 duplicate fanout
    expect(out.stats.notFound).toBe(1);
    expect(out.stats.billedRows).toBe(21);
    expect(out.stats.freeRows).toBe(3); // 1 duplicate + 1 not_found + 1 invalid
    expect(out.stats.chargedMicros).toBe(210_000);
    expect(out.stats.chargedFormatted).toBe("$0.21");
    expect(pollSizes.every((n) => n <= 20)).toBe(true);
    expect(env.getFlushCount()).toBeGreaterThan(0);

    // Duplicate row (row 24, index 23) received fanned-out email at $0.00
    expect(env.sheet.grid[23]?.[3]).toBe("person1@co1.example");
    expect(env.sheet.grid[23]?.[7]).toBe(0);
    // Invalid domain row (row 25, index 24) marked skipped at $0.00
    expect(env.sheet.grid[24]?.[4]).toBe("skipped");
    expect(env.sheet.grid[24]?.[7]).toBe(0);
  });

  it("runs runBulkVerify in Catch-All Rescue Mode and skips valid/invalid rows at $0.00", () => {
    const rows: unknown[][] = [
      ["Email", "Upstream Status"],
      ["already-good@acme.io", "valid"],
      ["already-bad@acme.io", "invalid"],
      ["already-deliv@acme.io", "deliverable"],
      ["rescue1@acme.io", "catch-all"],
      ["rescue2@acme.io", "accept_all"],
      ["rescue3@acme.io", "risky"],
      ["rescue4@acme.io", "unknown"],
      ["rescue5@acme.io", "grey"],
      ["rescue1@acme.io", "yellow"], // duplicate of rescue1
    ];

    const submittedEmails: string[] = [];
    const jobEmail = new Map<string, string>();
    let seq = 0;

    const env = loadGasSandbox({
      apiKey: TEST_API_KEY,
      sheetRows: rows,
      fetchHandler: (url, options) => {
        const body = JSON.parse(String(options.payload));
        if (url === "https://inboxfound.com/api/v1/verify/batch") {
          const results = body.jobs.map((item: { key: string; email: string }) => {
            submittedEmails.push(item.email);
            const id = `aaaaaaaa-0000-0000-0000-${String(++seq).padStart(12, "0")}`;
            jobEmail.set(id, item.email);
            return {
              key: item.key,
              email: item.email,
              job: {
                id,
                operation: "verify",
                execution_state: "queued",
                billing: "reserved",
                charged_micros: 0,
                rate_micros: 5_000,
                result: null,
              },
              error: null,
            };
          });
          return { status: 202, body: { results } };
        }

        if (url === "https://inboxfound.com/api/v1/jobs/batch") {
          const jobs = (body.ids as string[]).map((id) => {
            const email = jobEmail.get(id)!;
            const stillCatchAll = email === "rescue4@acme.io";
            return {
              id,
              operation: "verify",
              execution_state: "complete",
              billing: stillCatchAll ? "released" : "charged",
              charged_micros: stillCatchAll ? 0 : 5_000,
              rate_micros: 5_000,
              result: stillCatchAll
                ? {
                    operation: "verify",
                    email,
                    status: "catch_all",
                    reason: "catch_all_domain",
                    provider: "google",
                    catch_all: true,
                  }
                : {
                    operation: "verify",
                    email,
                    status: "valid",
                    reason: "profile_linked",
                    provider: "google",
                    catch_all: true,
                  },
            };
          });
          return { status: 200, body: { jobs } };
        }

        return { status: 404, body: { error: "not_found" } };
      },
    });

    const out = env.api.runBulkVerify({
      emailCol: 1,
      catchAllRescueMode: true,
      upstreamStatusCol: 2,
      timeBudgetMs: 60_000,
    });

    expect(out.done).toBe(true);
    // Already-decided rows NEVER sent to API
    expect(submittedEmails).toEqual([
      "rescue1@acme.io",
      "rescue2@acme.io",
      "rescue3@acme.io",
      "rescue4@acme.io",
      "rescue5@acme.io",
    ]);
    expect(out.stats.totalRows).toBe(9);
    expect(out.stats.skippedRescue).toBe(3); // valid, invalid, deliverable
    expect(out.stats.deduplicatedRows).toBe(1); // rescue1 duplicate
    expect(out.stats.valid).toBe(5); // 4 unique rescued + 1 duplicate fanout
    expect(out.stats.catchAll).toBe(1); // rescue4 unresolved ($0)
    expect(out.stats.billedRows).toBe(4);
    expect(out.stats.freeRows).toBe(5); // 3 skipped + 1 catch_all + 1 duplicate
    expect(out.stats.chargedMicros).toBe(20_000);
    expect(out.stats.chargedFormatted).toBe("$0.02");

    // Skipped rows left untouched (empty cells, never written)
    expect(env.sheet.grid[1]?.[2]).toBe("");
    expect(env.sheet.grid[2]?.[2]).toBe("");
    expect(env.sheet.grid[3]?.[2]).toBe("");
    // Rescued row received valid + profile_linked + $0.005
    expect(env.sheet.grid[4]?.[2]).toBe("valid");
    expect(env.sheet.grid[4]?.[3]).toBe("profile_linked");
    expect(env.sheet.grid[4]?.[6]).toBe(0.005);
    // Duplicate rescued row fanned out at $0.00
    expect(env.sheet.grid[9]?.[2]).toBe("valid");
    expect(env.sheet.grid[9]?.[6]).toBe(0);
    // Still catch_all row billed $0.00
    expect(env.sheet.grid[7]?.[2]).toBe("catch_all");
    expect(env.sheet.grid[7]?.[6]).toBe(0);
  });

  it("handles 202 pending follow-up poll, never caches pending state, and inspects active headers", () => {
    let pollCalls = 0;
    const env = loadGasSandbox({
      apiKey: TEST_API_KEY,
      sheetRows: [
        ["Full Name", "Company Domain", "Email", "Verification Status"],
        ["Jane Doe", "acme.io", "jane@acme.io", "catch_all"],
      ],
      fetchHandler: (url) => {
        if (url === "https://inboxfound.com/api/v1/find?wait=true") {
          return {
            status: 202,
            body: {
              id: "44444444-4444-4444-4444-444444444444",
              operation: "find",
              execution_state: "running",
              billing: "reserved",
              charged_micros: 0,
              rate_micros: 10_000,
              result: null,
            },
          };
        }
        if (url.startsWith("https://inboxfound.com/api/v1/jobs/44444444-")) {
          pollCalls++;
          return {
            status: 200,
            body: {
              id: "44444444-4444-4444-4444-444444444444",
              operation: "find",
              execution_state: "running",
              billing: "reserved",
              charged_micros: 0,
              rate_micros: 10_000,
              result: null,
            },
          };
        }
        return { status: 404, body: { error: "not_found" } };
      },
    });

    const headerInfo = env.api.getActiveSheetHeaders();
    expect(headerInfo.sheetName).toBe("Leads");
    expect(headerInfo.rowCount).toBe(1);
    expect(headerInfo.suggested).toEqual({
      nameCol: 1,
      firstNameCol: null,
      lastNameCol: null,
      domainCol: 2,
      emailCol: 3,
      statusCol: 4,
    });

    expect(env.api.INBOXFOUND_FIND("Jane Doe", "acme.io")).toBe("pending");
    expect(pollCalls).toBe(1);
    // Running/non-terminal state MUST NOT be cached as a final miss
    expect(env.cacheStore.size).toBe(0);
  });

  it("stops cleanly on fatal 401 during batch poll instead of looping", () => {
    const env = loadGasSandbox({
      apiKey: TEST_API_KEY,
      sheetRows: [
        ["Email"],
        ["jane@acme.io"],
      ],
      fetchHandler: (url) => {
        if (url === "https://inboxfound.com/api/v1/verify/batch") {
          return {
            status: 202,
            body: {
              results: [
                {
                  key: "gsv_20261211_test",
                  email: "jane@acme.io",
                  job: {
                    id: "55555555-5555-5555-5555-555555555555",
                    operation: "verify",
                    execution_state: "queued",
                    billing: "reserved",
                    charged_micros: 0,
                    rate_micros: 5_000,
                    result: null,
                  },
                  error: null,
                },
              ],
            },
          };
        }
        if (url === "https://inboxfound.com/api/v1/jobs/batch") {
          return { status: 401, body: { error: "invalid_or_revoked_key" } };
        }
        return { status: 404, body: { error: "not_found" } };
      },
    });

    const out = env.api.runBulkVerify({ emailCol: 1, timeBudgetMs: 10_000 });
    expect(out.done).toBe(true);
    expect(out.state).toBeNull();
    expect(out.stats.stoppedReason).toBe("invalid_or_revoked_key");
    expect(out.stats.stoppedMessage).toMatch(/Invalid or revoked InboxFound API key/);
  });
});

describe("gas/Sidebar.html validation", () => {
  it("is self-contained valid HTML with syntactically valid JS calling all required RPC handlers", () => {
    const html = fs.readFileSync(SIDEBAR_HTML, "utf8");
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("<style>");
    expect(html).toContain("<script>");
    // Self-contained: no external CDN script/stylesheet links
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+rel=["']stylesheet["']/i);

    // Extracts inline script and validates JS syntax
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    expect(() => new Function(scriptMatch![1]!)).not.toThrow();

    // Calls all required RPC handlers
    for (const handler of [
      "saveApiKey",
      "getAccountSummary",
      "getActiveSheetHeaders",
      "runBulkFind",
      "runBulkVerify",
    ]) {
      expect(html).toContain(handler);
    }
    expect(html).toContain("Catch-All Rescue Mode");
    expect(html).toContain("$0.00");
  });
});

describe("repository hygiene (zero secrets, PII, or placeholder bugs)", () => {
  function walkRepo(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.name === "dist"
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...walkRepo(full));
      } else {
        out.push(full);
      }
    }
    return out;
  }

  it("contains zero secrets, live keys, or unresolved placeholder tokens", () => {
    const files = walkRepo(ROOT);
    expect(files.length).toBeGreaterThan(5);

    const forbiddenPatterns: Array<{ name: string; re: RegExp }> = [
      { name: "Stripe/Clerk live secret", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/ },
      { name: "Clerk publishable key", re: /\bpk_(?:live|test)_[A-Za-z0-9]{12,}\b/ },
      { name: "GitHub PAT", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
      { name: "Unresolved placeholder", re: /\b(?:FIXME|TODO|TBD|REPLACE_ME|YOUR_DOMAIN_HERE)\b/ },
    ];

    for (const file of files) {
      if (file === __filename || file.endsWith("package-lock.json")) continue;
      const content = fs.readFileSync(file, "utf8");
      for (const { name, re } of forbiddenPatterns) {
        expect(re.test(content), `${name} found in ${path.relative(ROOT, file)}`).toBe(false);
      }
      // Ensure no embedded live InboxFound API keys outside synthetic unit test fixtures
      expect(
        /\bak_[A-Za-z0-9_-]{20,}\b/.test(content),
        `Potential ak_ token in ${path.relative(ROOT, file)}`,
      ).toBe(false);
    }
  });
});
