# SiteIQ browser extension (Phase 9)

Thin Chrome MV3 client around the existing SiteIQ API — no duplicate
scanner, no privileged secret ships with it.

- **Quick local checks** run deterministically in the current tab's DOM
  (title, meta description, H1 count, image alt, viewport, lang,
  canonical). They are labelled as quick checks, not a scan, and no
  page content leaves the browser.
- **Run full scan** creates a real scan of the current tab URL on your
  own SiteIQ API (via `@siteiq/sdk`), polls compact status/scores/top
  findings, and deep-links to the dashboard for full evidence.
  Closing the popup stops polling; the scan continues server-side.

## Build + load unpacked

```bash
pnpm install
pnpm --filter @siteiq/extension run build   # outputs apps/extension/dist
```

Then in Chrome: `chrome://extensions` → enable **Developer mode** →
**Load unpacked** → select `apps/extension/dist`.

## Configure

Open the popup → **Settings**:

- API base URL (default `http://localhost:4000`)
- Dashboard URL (default `http://localhost:5173`)
- API key — write-scoped `siq_live_...` from Dashboard → API Keys
- Project ID — from the dashboard project URL

Settings live in `chrome.storage.local` on this device only (never
synced). The key field is masked.

## Permissions

Manifest permissions are only `activeTab`, `scripting`, `storage`.
There is no standing host access and no declared content script: the
quick-check script is injected into the current tab when you open the
popup. Access to your API origin is requested at runtime via
`optional_host_permissions` when you save settings / run a scan, and
Chrome lets you revoke it per-site. No remote code; extension pages
run under a `script-src 'self'` CSP.

## Not done

Chrome Web Store publishing is not done — load unpacked for now.
Firefox/Safari ports are not built (MV3 APIs used are Chrome's).
