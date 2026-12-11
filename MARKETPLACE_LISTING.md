# Google Workspace Marketplace Listing — InboxFound for Google Sheets

Ready-to-submit listing metadata, OAuth scope justifications, and reviewer test plan for the Google Workspace Marketplace SDK console.

---

## Store Listing Metadata

| Field | Value |
| --- | --- |
| **Application Name** | InboxFound — B2B Email Finder & Catch-All Verifier |
| **Short Description** *(78 / 80 chars)* | Find verified B2B emails & rescue catch-all lists in Sheets. $0 on misses. |
| **Primary Category** | Sales & CRM |
| **Secondary Category** | Productivity |
| **Host Application** | Google Sheets |
| **Pricing Model** | Free add-on (requires prepaid InboxFound API balance; $0.00 charged on misses, catch-alls, unknowns, and skipped rows) |
| **Languages** | English (`en`) |
| **Homepage URL** | `https://inboxfound.com` |
| **Application Dashboard URL** | `https://inboxfound.com/app` |
| **Privacy Policy URL** | `https://inboxfound.com/privacy` |
| **Terms of Service URL** | `https://inboxfound.com/terms` |
| **Support Email** | `jarvis@newbizbot.ai` |
| **Developer Name** | InboxFound / NewBizBot |

---

## Detailed Description (Storefront Copy)

**Find verified B2B work emails and rescue catch-all lists right inside Google Sheets — pay only when you get a verified answer.**

InboxFound brings verified B2B email discovery and catch-all email verification directly into your spreadsheets via custom sheet formulas and a fast bulk-enrichment sidebar.

### Key Features

- **Custom Sheet Functions (6-Hour Caching):**
  - `=INBOXFOUND_FIND(name, domain)` — Returns a verified work email from a person's name and company domain or website URL (automatically strips `https://`, `www.`, paths, and query parameters). Returns blank (`""`) on miss or unknown at **$0.00**.
  - `=INBOXFOUND_VERIFY(email)` — Returns `valid`, `invalid`, `catch_all`, or `unknown` with identity-lane verification on accept-all domains.
  - Both formulas memoize results for 6 hours via Google Apps Script `CacheService` so spreadsheet recalculations never waste credits.

- **Bulk Enrichment Sidebar:**
  - Enrich hundreds or thousands of rows from **InboxFound → Open Bulk Sidebar**.
  - Supports **Full Name** or **First Name + Last Name** columns with automatic header detection.
  - Deduplicates repeated leads across the sheet automatically and fans out results to every matching row at **$0.00** extra cost.
  - Writes settled rows incrementally with live progress and exact ledger spend reporting.

- **Catch-All Rescue Mode:**
  - Already verified your list with ZeroBounce, NeverBounce, MillionVerifier, or another verifier?
  - Enable **Catch-All Rescue Mode**, pick your upstream status column, and InboxFound verifies **only** unresolved rows (`catch_all`, `accept_all`, `risky`, `unknown`, `inconclusive`, `unverifiable`, `unconfirmed`, `grey`, `gray`, `yellow`).
  - Already-decided `valid` and `invalid` rows are skipped untouched at **$0.00**.

- **Honest Prepaid Pricing:**
  - No monthly seat fees or expiring credit packs.
  - Live wallet balance, per-hit rates, and remaining find/verify estimates visible right inside the sidebar.
  - **$0.00** charged on `not_found`, `unknown`, unresolved `catch_all`, malformed rows, and duplicates.

- **Privacy & Least-Privilege Security:**
  - Accesses **only** the currently open spreadsheet (`spreadsheets.currentonly`).
  - External requests are allowlisted strictly to `https://inboxfound.com/`.
  - Your API key is stored privately in your Google User Properties and never shared with other spreadsheet collaborators.

---

## OAuth Scopes & Justification (For Google OAuth Verification Review)

The manifest (`gas/appsscript.json`) requests only **three** least-privilege scopes and pins `urlFetchWhitelist` exclusively to `https://inboxfound.com/`:

| OAuth Scope | Classification | Justification |
| --- | --- | --- |
| `https://www.googleapis.com/auth/spreadsheets.currentonly` | Narrow / Current Doc Only | Required solely to read input columns (name, domain/website URL, email, optional upstream verification status) from the active spreadsheet and write InboxFound output columns back into that same active sheet when the user runs a formula or clicks **Run Bulk Find** / **Run Bulk Verify**. Never accesses any other spreadsheet or Google Drive file. |
| `https://www.googleapis.com/auth/script.external_request` | External HTTP (`urlFetchWhitelist: ["https://inboxfound.com/"]`) | Required to call InboxFound's HTTPS REST API (`GET /api/v1/account`, `POST /api/v1/find`, `POST /api/v1/verify`, `POST /api/v1/find/batch`, `POST /api/v1/verify/batch`, `GET /api/v1/jobs/{id}`, `POST /api/v1/jobs/batch`) using the user's personal Bearer API key. Manifest `urlFetchWhitelist` enforces that no other external domain can be contacted. |
| `https://www.googleapis.com/auth/script.container.ui` | Container UI | Required to render the **InboxFound** menu, API key setup / balance dialogs, and the self-contained HTML **Bulk Sidebar** (`gas/Sidebar.html`). |

### Data Handling & Storage Summary

- **API Key Storage:** Stored per-user in `PropertiesService.getUserProperties()` under `INBOXFOUND_API_KEY`; never written to spreadsheet cells, logs, or document properties.
- **Caching:** Lookup outputs for custom functions are temporarily cached per-user in Apps Script `CacheService` (maximum 6 hours / `21,600` seconds) using SHA-256 hashed keys (`<= 250` chars) so no raw lead data appears in cache keys.
- **Third-Party Sharing:** Zero third-party trackers, zero CDN scripts inside `Sidebar.html`, and zero data sent to any host outside `https://inboxfound.com/`.
- **Data Policy Links:** [Privacy Policy](https://inboxfound.com/privacy) · [Terms of Service](https://inboxfound.com/terms).

---

## Reviewer Testing Instructions (Google Marketplace Verification)

1. **Create a Test Sheet** with two tabs:
   - Tab `Find Test`: columns `Full Name`, `Company Website` with 2–3 sample rows (e.g., `"Jane Doe"`, `"https://www.example.com/about"`).
   - Tab `Verify Rescue Test`: columns `Email`, `Upstream Status` with sample rows marked `valid`, `invalid`, `catch-all`, and `unknown`.
2. **Connect API Key:**
   - Open **InboxFound → Open Bulk Sidebar** (or **InboxFound → Set API Key**).
   - Enter the demo API key provided in the Marketplace reviewer notes field and click **Verify & Save Key**.
   - Confirm the live balance card updates with available USD balance and scopes (`find`, `verify`).
3. **Test Custom Functions:**
   - In a cell, enter `=INBOXFOUND_FIND(A2, B2)` and confirm it returns a verified email or blank string without error.
   - In a cell, enter `=INBOXFOUND_VERIFY("test@example.com")` and confirm it returns one of `valid`, `invalid`, `catch_all`, or `unknown`.
4. **Test Bulk Find:**
   - In the sidebar **Find Emails** tab, select the name and domain columns and click **Run Bulk Find**.
   - Confirm output columns (`InboxFound Email`, `InboxFound Find Status`, `InboxFound Confidence`, `InboxFound Mailbox`, `InboxFound Charged ($)`) are added and populated incrementally with a `$0.00` summary banner for any misses/duplicates.
5. **Test Catch-All Rescue Mode:**
   - Switch to `Verify Rescue Test`, open the **Verify & Rescue** tab, enable **Catch-All Rescue Mode**, select `Email` and `Upstream Status`, and click **Run Catch-All Rescue**.
   - Confirm `valid` and `invalid` upstream rows are skipped untouched at `$0.00` and only `catch-all` / `unknown` rows are processed.
6. **Disconnect:**
   - Click **Change Key → Clear** and confirm the saved API key is removed from `UserProperties`.

---

## Marketplace Visual Assets Checklist

- **App Icon (128×128 px, 32×32 px PNG):** InboxFound pixel mark (`#141312` background, `#fafaf9` inbox frame, `#f35c22` drop pixel — source: `inboxfound.com/apple-icon.png`).
- **Card Banner (220×140 px PNG):** Dark obsidian banner with InboxFound mark + `"Find & Rescue B2B Emails in Sheets"`.
- **Screenshots (1280×800 px PNG, 3–5 images):**
  1. Bulk Sidebar open alongside a Google Sheet showing live balance & `Find Emails` results.
  2. `Verify & Rescue` tab with **Catch-All Rescue Mode** enabled and `$0.00` skipped-row savings banner.
  3. Custom formulas `=INBOXFOUND_FIND(A2, B2)` and `=INBOXFOUND_VERIFY(C2)` in action.
