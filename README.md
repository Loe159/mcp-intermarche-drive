# mcp-intermarche-drive — hardened fork

Unofficial local MCP server for Intermarché Drive. Searches the catalogue and reads the basket in a dedicated Chromium session. No checkout, payment, account management or delivery-slot booking tools.

## Security model

- A private inherited CDP pipe replaces TCP debugging. There is no port 9222, browser attachment, externally supplied CDP URL or remote debugging listener.
- The MCP launches and owns one visible Chromium instance and closes it when the MCP stops. Use a new dedicated profile; it is persistent and remains sensitive.
- Only exact HTTPS origin `https://www.intermarche.com` and the two fixed API paths are allowed for application requests. Redirects fail closed; foreign pages are not inspected. Resolve legitimate login and anti-bot challenges manually in Chromium.
- Read-only tools are registered by default. Cart synchronization uses the site's private POST API with empty events; the site may still create or reconcile an anonymous basket.
- With writes enabled, every change requires a separate local OS dialog, defaults to denial, and expires after 60 seconds. The MCP client cannot approve via a tool. The cart and session are rechecked after approval. No automatic retries of mutation events.
- MCP results omit full browser URLs, titles, cart IDs, image URLs and raw HTTP errors. Product names and other catalogue content remain untrusted data.
- Browser session identifiers remain in memory. The profile directory and any local same-user processes remain part of the trust boundary.
- No security guarantee against a malicious OS user, arbitrary code execution by an MCP host, compromised Chromium, or a compromised Intermarché website. Prefer a dedicated OS user or VM, restricted filesystem, and a patched browser. Do not mount other secrets or browser profiles.

## Installation

Requires Node.js 22+, visible Chromium, and a graphical session.

```bash
git clone https://github.com/Loe159/mcp-intermarche-drive.git
cd mcp-intermarche-drive
npm ci --ignore-scripts
npm run build
npm test
npm run smoke
npm audit --audit-level=low
```

Connect as a local stdio MCP server:

```json
{
  "mcpServers": {
    "intermarche-drive": {
      "command": "node",
      "args": ["/absolute/path/mcp-intermarche-drive/dist/src/index.js"]
    }
  }
}
```

Call `browser_status` to launch Chromium, select the store and Drive withdrawal, and sign in manually if needed. If the browser closes, restart the MCP. Never log into other services with its profile.

### Enable cart writes (optional)

On Linux, install `zenity` in the trusted executable PATH; macOS uses the system `osascript`. Windows writes fail closed until a native approval mechanism is implemented. No headless writes.

Set `INTERMARCHE_ENABLE_WRITES=true` in the MCP environment, restart, and accept each individual local prompt after checking product, quantities, store and substitution. Missing GUI, missing helper, rejection, timeout or changed basket means no mutation is sent. Keep MCP host permissions restrictive too.

## Tools

| Tool | Mode |
| --- | --- |
| browser_status | browser readiness, store and login status (best effort) |
| search_product | catalogue search |
| get_cart | normalized basket, without basket identifier |
| add_to_cart | optional, approved incremental addition, maximum total line quantity 99 |
| update_quantity | optional, approved absolute quantity (0 removes) |
| remove_from_cart | optional, approved removal |
| set_substitution | optional, approved substitution preference |

Search first for a product that is not already in the cart. Substitutions default to false on additions.

## Configuration

| Variable | Default |
| --- | --- |
| INTERMARCHE_CHROME_PATH | Chromium executable on PATH / platform Chrome |
| INTERMARCHE_CHROME_PROFILE_DIR | ~/.mcp-intermarche-drive/chrome-secure |
| INTERMARCHE_ENABLE_WRITES | false (exact string true enables) |
| INTERMARCHE_PDV_REF | optional assertion; must match browser's actual store |
| INTERMARCHE_CATALOG_ID | 641 |
| INTERMARCHE_MIN_INTERVAL_MS | 1100 (min 1000) |
| INTERMARCHE_JITTER_MS | 500 |
| INTERMARCHE_MAX_RETRIES | 2 (0–2, HTTP 429 reads only) |
| INTERMARCHE_BACKOFF_BASE_MS | 1800 |
| INTERMARCHE_CDP_TIMEOUT_MS | 30000 |

Remove old CDP port, external-browser and headless configuration. The new profile does not reuse the previous session: log in again. A custom profile path must be empty or previously initialized by this fork. POSIX permissions are restricted to its owner; on Windows use a private user directory with appropriate ACLs.

## Verification

Run the tests and smoke test before deployment. The optional live read-only smoke test (`npm run smoke:live`) opens the dedicated Chromium session and requires an active Drive store; it prints only counts. The private website API can change without warning, so validate the visible basket before checkout.

The original design and API notes in `docs/` describe the upstream adapter; this README and `SECURITY.md` supersede the old TCP CDP guidance.

MIT; see LICENSE and NOTICE. This project is unofficial and not affiliated with Intermarché.
