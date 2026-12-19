# InboxFound for Google Sheets

Official Google Sheets Add-on (Google Apps Script, V8 runtime) for **InboxFound** — find verified B2B work emails and rescue catch-all / risky email lists directly inside Google Sheets.

- **Pay only on verified hits:** Not-found, unknown, unresolved catch-all, invalid syntax, skipped, and duplicate rows cost **$0.00**.
- **Custom Sheet Formulas:** `=INBOXFOUND_FIND(name, domain)` and `=INBOXFOUND_VERIFY(email)` with automatic **6-hour `CacheService` memoization**.
- **Bulk Enrichment Sidebar:** Process full sheets with smart column auto-detection, automatic deduplication & result fanout, chunked batch polling (`<= 20` IDs per `/api/v1/jobs/batch` call), incremental sheet writes, and real-time `$0.00` savings reporting.
- **Catch-All Rescue Mode:** Point Bulk Verify at an upstream status column (from ZeroBounce, NeverBounce, MillionVerifier, Apollo, etc.) to verify **only** `catch_all`, `accept_all`, `risky`, `unknown`, `inconclusive`, `unverifiable`, `unconfirmed`, `grey`, `gray`, and `yellow` rows — skipping already-decided `valid`/`invalid` rows at **$0.00**.
- **Least-Privilege Security:** Scoped strictly to the active spreadsheet (`spreadsheets.currentonly`) with `urlFetchWhitelist` restricted exclusively to `https://inboxfound.com/`.

---

## Quick Start — Option 1: Copy-Paste Manual Setup (Zero CLI Required)

`gas/Code.gs`, `gas/Sidebar.html`, and `gas/appsscript.json` are completely self-contained with zero external runtime dependencies.

1. Open your Google Sheet and click **Extensions → Apps Script**.
2. In the Apps Script editor, replace the contents of `Code.gs` with [`gas/Code.gs`](./gas/Code.gs).
3. Click **+ → HTML**, name the file **`Sidebar`** (exact capitalization), and paste [`gas/Sidebar.html`](./gas/Sidebar.html).
4. Click **Project Settings (gear icon)** → enable **"Show `appsscript.json` manifest file in editor"**, then replace `appsscript.json` with [`gas/appsscript.json`](./gas/appsscript.json).
5. Save the project, return to your Google Sheet, and reload the browser tab.
6. Click **InboxFound → Set API Key** (or **InboxFound → Open Bulk Sidebar**) and paste your API key from [inboxfound.com/app](https://inboxfound.com/app).

---

## Quick Start — Option 2: Deploy with `clasp`

1. Install Google's Apps Script CLI and sign in:
   ```bash
   npm install -g @google/clasp
   clasp login
   ```
2. Create or bind a Google Sheets Apps Script project pointing at `gas/`:
   ```bash
   # New standalone add-on project:
   clasp create --type sheets --title "InboxFound" --rootDir gas

   # Or bind to an existing Script ID by creating .clasp.json (gitignored):
   # { "scriptId": "<YOUR_SCRIPT_ID>", "rootDir": "gas" }
   ```
3. Push the self-contained Apps Script files and optionally create a versioned deployment:
   ```bash
   clasp push
   clasp deploy --description "InboxFound Google Sheets Add-on v1.0.0"
   ```

---

## Custom Functions Reference

### `=INBOXFOUND_FIND(name, domain)`

Finds a verified B2B work email address for a person at a company domain or website URL.

- **Parameters:**
  - `name`: Full name (e.g. `"Jane Doe"`).
  - `domain`: Bare domain or website URL (e.g. `"acme.io"` or `"https://www.acme.io/about?utm=x"` — automatically normalized to `acme.io`).
- **Returns:** Verified work email string (e.g. `"jane@acme.io"`), or `""` on `not_found`, `unknown`, or invalid input (`$0.00` on misses).
- **Endpoint:** `POST https://inboxfound.com/api/v1/find?wait=true`
- **Caching:** Memoized for **6 hours** (`21,600` seconds) in Apps Script `CacheService` so sheet recalculations never trigger redundant lookups.

### `=INBOXFOUND_VERIFY(email)`

Verifies an email address, including identity-lane resolution on catch-all (accept-all) domains.

- **Parameters:**
  - `email`: Email address (e.g. `"jane@acme.io"`).
- **Returns:** `"valid"` | `"invalid"` | `"catch_all"` | `"unknown"` (returns `""` for blank cells and `"invalid"` locally for malformed syntax at `$0.00`).
- **Endpoint:** `POST https://inboxfound.com/api/v1/verify?wait=true`
- **Caching:** Memoized for **6 hours** (`21,600` seconds) in Apps Script `CacheService`.

> **Tip:** Google Sheets limits custom functions to 30 seconds per formula evaluation. For lists of 20+ rows, use **InboxFound → Open Bulk Sidebar**, which batches, deduplicates, polls cleanly in time-budgeted slices, and writes completed rows incrementally.

---

## Bulk Sidebar & Catch-All Rescue Mode

Open **InboxFound → Open Bulk Sidebar** to access:

1. **Account Balance Card:** Live wallet balance, estimated finds/verifies, per-hit rates, and active API key scopes via `GET /api/v1/account` (free).
2. **Find Emails Tab:**
   - Supports **Full Name** or **First + Last Name** columns plus **Domain / Website URL** normalization.
   - Deduplicates identical leads across your sheet so duplicates are queried once and fanned out at `$0.00`.
   - Writes output columns: `InboxFound Email`, `InboxFound Find Status`, `InboxFound Confidence`, `InboxFound Mailbox`, `InboxFound Charged ($)`.
3. **Verify & Rescue Tab:**
   - Toggle **Catch-All Rescue Mode** and pick your upstream verifier's status column.
   - Only rows whose upstream status matches `catch_all`, `catchall`, `catch-all`, `accept_all`, `acceptall`, `accept-all`, `risky`, `unknown`, `inconclusive`, `unverifiable`, `unconfirmed`, `grey`, `gray`, or `yellow` (case-insensitive) are sent to InboxFound.
   - Already-decided `valid`, `invalid`, `deliverable`, or `undeliverable` rows are skipped untouched at **$0.00**.
   - Writes output columns: `InboxFound Status`, `InboxFound Reason`, `InboxFound Provider`, `InboxFound Catch-All`, `InboxFound Charged ($)`.

---

## API Contract & OAuth Scopes

### InboxFound REST API Endpoints Used

| Feature | Method & Endpoint | Notes |
| --- | --- | --- |
| Account & Balance Check | `GET https://inboxfound.com/api/v1/account` | Free, read-only wallet & scope check |
| Custom Function Find | `POST https://inboxfound.com/api/v1/find?wait=true` | Sync wait + 6h `CacheService` cache |
| Custom Function Verify | `POST https://inboxfound.com/api/v1/verify?wait=true` | Sync wait + 6h `CacheService` cache |
| Single Job Follow-Up | `GET https://inboxfound.com/api/v1/jobs/{id}?wait=12` | Only if `202` returned quickly inside budget |
| Bulk Find Admission | `POST https://inboxfound.com/api/v1/find/batch` | Deterministic daily idempotency keys |
| Bulk Verify Admission | `POST https://inboxfound.com/api/v1/verify/batch` | Deterministic daily idempotency keys |
| Bulk Status Polling | `POST https://inboxfound.com/api/v1/jobs/batch` | Strictly `<= 20` job IDs per request |

All requests authenticate with `Authorization: Bearer <INBOXFOUND_API_KEY>` stored privately per user in `PropertiesService.getUserProperties()`.

### OAuth Scopes (`gas/appsscript.json`)

- `https://www.googleapis.com/auth/spreadsheets.currentonly` — read/write only the active spreadsheet where the user invokes InboxFound.
- `https://www.googleapis.com/auth/script.external_request` — call `https://inboxfound.com/api/v1/*` (restricted via `urlFetchWhitelist`).
- `https://www.googleapis.com/auth/script.container.ui` — render the InboxFound menu, dialogs, and Bulk Sidebar.

---

## Development & Testing

Pure domain/email/name normalization, Catch-All Rescue detection, batch chunking/deduplication/fanout, and SHA-256 cache/idempotency key generation live in [`src/core.ts`](./src/core.ts) and are compiled cleanly into [`gas/Code.gs`](./gas/Code.gs) via `npm run build:gas`.

```bash
npm install
npm run build:gas   # Transpile src/core.ts into gas/Code.gs
npm run check:gas   # Verify zero drift between src/core.ts and gas/Code.gs
npm run typecheck   # Strict TypeScript check
npm test            # Run Vitest unit + GAS sandbox smoke tests
```

---

## Support & Legal

- **Dashboard & API Keys:** [https://inboxfound.com/app](https://inboxfound.com/app)
- **Privacy Policy:** [https://inboxfound.com/privacy](https://inboxfound.com/privacy)
- **Terms of Service:** [https://inboxfound.com/terms](https://inboxfound.com/terms)
- **Support:** [jarvis@newbizbot.ai](mailto:jarvis@newbizbot.ai)
- **License:** [MIT](./LICENSE)

## Local development with Bun 1.5

Use `bun install --frozen-lockfile --linker hoisted --ignore-scripts` for development. Keep the npm lockfile for Node workflows. After changing dependencies with npm, regenerate `bun.lock` with `bun pm migrate --force` and commit both lockfiles.

Run `npm test` for isolated Bun tests or `npm run test:vitest` for Node compatibility. Use `bun run format` to format source files.
