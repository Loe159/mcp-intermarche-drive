# Security and deployment

This fork uses a private CDP pipe (no debug TCP listener), exact-origin API restrictions, local per-mutation confirmation and read-only defaults. Do not run Chromium as root or disable its sandbox. Use a patched Chromium version, a dedicated OS user and a separate graphical session or VM for stronger isolation. The browser and MCP must run under the same dedicated account; do not grant the MCP host arbitrary shell access to that account or approval becomes bypassable.

On Linux, use zenity from a trusted PATH. macOS uses the system osascript. Windows write tools fail closed. Do not automate approval dialogs. An attacker with access to the same OS identity, display session, profile or executable path can still tamper with the session. The final in-page write checks the same cookie identifiers and storage snapshot immediately before fetch. Server-side concurrent changes (for example on a second device) cannot be ruled out; always review the actual basket before checkout.

The profile is sensitive even after logout. Stop old Chromium instances using TCP debugging and remove old CDP configuration. Use the new profile and sign in manually. Never expose a debugger through a LAN, tunnel or proxy.

Use a cloud LLM only if you accept transmitting shopping contents and product queries to that provider. No raw session tokens, cart IDs or response bodies are intentionally returned.

Keep dependencies locked, install with npm ci --ignore-scripts, run npm audit and apply security updates. No automated checkout, payment or account changes.

Report vulnerabilities privately to the fork maintainer.
