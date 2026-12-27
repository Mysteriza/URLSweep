# URLSweep

URLSweep removes tracking parameters from URLs with Manifest V3. A small
network layer strips universally safe click identifiers before a navigation
loads, and a content script then applies the full ClearURLs rule catalog
in the page, scoped to each provider's domain pattern and exceptions.
There is no persistent background page, no analytics, and no data leaves
the device except one weekly download of the ClearURLs rules.

## Features

- Provider-scoped cleaning from the upstream ClearURLs catalog: a rule
  only applies on the domains its provider declares, so generic names
  such as `type`, `app`, or `from` are never stripped on unrelated sites.
- Upstream exceptions honored, including the global provider's exception
  list (for example `cloudflare.com`), plus authentication-page skipping.
- Custom tracker parameters and a per-site allowlist.
- Manual URL purifier in the popup, with the same provider scoping and
  hash-parameter cleaning.
- Local statistics for 30 days: total blocked, today, past 7 days.
- Backup and restore of allowlist, custom parameters, and statistics.
- OAuth and functional parameters (`code`, `state`, `access_token`,
  `wctx`, `login_hint`, `v`, `t`, `list`, and more) are never stripped
  by either layer.

## Screenshots

Popup, active on the current site:

<img width="340" alt="URLSweep popup showing active status for www.example.com, site toggle, pause button, manual purifier, and blocked count" src="screenshots/popup.png" />

Options page, version 1.1.1:

<img width="720" alt="URLSweep options page showing filter rules, statistics dashboard, and website allowlist" src="screenshots/options.png" />

## Installation

Requires Chrome 116 or newer.

### From a release

1. Go to the [Releases](https://github.com/Mysteriza/NeatURLs/releases) page.
2. Download `URLSweep.zip` from the latest release.
3. Extract it to a permanent folder.
4. Open `chrome://extensions/` and enable Developer mode.
5. Choose **Load unpacked** and select the extracted folder.

### From this repository

1. Clone the repository: `git clone https://github.com/Mysteriza/NeatURLs.git`
2. Open `chrome://extensions/`, enable Developer mode, choose
   **Load unpacked**, and select the cloned folder.

## How it works

Examples:

- `https://www.example.com/article?fbclid=IwAR3...` becomes `https://www.example.com/article`
- `https://www.example.com/?gclid=EAIaIQob...` becomes `https://www.example.com/`
- `https://www.example.com/sale?utm_source=newsletter&utm_medium=email&utm_campaign=spring_sale` becomes `https://www.example.com/sale`
- `https://www.amazon.com/dp/B001/ref=sr_1_1?qid=1517757263` becomes `https://www.amazon.com/dp/B001`
- `https://www.epicgames.com/store/en-US/?epic_affiliate=123&type=store` becomes `https://www.epicgames.com/store/en-US/?type=store`

Two layers, by design:

1. **Network layer (service worker).** `declarativeNetRequest` rules remove
   only exact click identifiers that are tracking-only on every site
   (`utm_*`, `fbclid`, `gclid`, `msclkid`, and similar, listed as
   `GLOBAL_DNR_PARAMS` in `shared.js`) plus your custom parameters, from
   main-frame and sub-frame requests. This layer runs before any page
   code and cannot evaluate per-site exceptions, so domain-scoped rules
   never reach it. Redirect-based stripping is skipped entirely on
   YouTube, several Google product hosts, and auth or app shells
   (`account.proton.me`, `signup.live.com`, `login.live.com`,
   `dash.cloudflare.com`, `teams.microsoft.com`), where a redirect can
   break sign-in or app boot. The content script still cleans those
   hosts in-page.
2. **Content script.** Runs at `document_start` and applies the ClearURLs
   catalog the way upstream defines it: each provider's `urlPattern`
   regex scopes its `rules` and `referralMarketing` field regexes and its
   `rawRules` URL rewrites, and a matching `exceptions` regex leaves the
   URL completely alone. It also handles SPA navigations (Navigation API,
   `popstate`, `hashchange`, plus a 1-second check that pauses while the
   tab is hidden) and skips authentication pages such as `/login` or
   `/callback`.

Both layers share one protected-parameter list in `shared.js`, so a
parameter the content script keeps is also a parameter the network layer
cannot strip. The service worker checks upstream daily and downloads at
most once a week.

Not implemented, deliberately: redirector unwrapping (`redirections`)
and ad-domain blocking (`completeProvider`). Both were left out rather
than approximated, because a wrong redirect or block breaks the
destination page.

## Permissions

| Permission | Why it is requested |
| --- | --- |
| `declarativeNetRequest` | Removes the global click identifiers before navigation. |
| `storage` | Settings, cached providers, and statistics, stored locally only. |
| `tabs` | The popup reads the current tab's domain and reloads it after a toggle. |
| `alarms` | Daily rules check and the periodic statistics flush. |
| `webRequest` | Counts parameters removed by network redirects for statistics. The listener only observes redirects; it never blocks or modifies requests. |
| Host permission `<all_urls>` | Cleaning has to apply to every site, and the content script has to run everywhere. |

No analytics, accounts, or remote code. The only network request the
extension makes is the rules download from `rules2.clearurls.xyz`.

## Usage

- Open the popup on any page to see whether filtering is active for that
  site, pause filtering for the site, or pause the extension everywhere.
  Both toggles reload the current tab.
- Paste a link into **Manual URL Purifier** and choose **Purify** (Enter
  works too). The cleaned URL replaces the input and is copied to the
  clipboard. Provider rules only apply when the pasted URL matches their
  provider pattern, exactly as in the browser.
- Open the options page from the popup gear icon to manage the allowlist,
  custom parameters, statistics, and backup files. Imports are checked:
  domains and parameter names must be plain values, protected parameters
  are skipped, and backup files over 1 MB are rejected.
- Custom parameters apply to every website by design. Pick names
  carefully: a generic name such as `type` will be stripped everywhere,
  on sites where the app may need it. When in doubt, allowlist the site
  instead.

## Project structure

```text
manifest.json        Manifest V3 declaration, single version source
background.js        Service worker: DNR subset rules, upstream sync, statistics
content.js           In-page provider-scoped cleaning for SPA navigations
shared.js            Protected parameters, provider compiler, URL cleaning
popup/               Toolbar popup
options/             Settings page
tests/               Node tests, no dependencies (npm test)
screenshots/         README images only, not shipped in the release ZIP
build.ps1            Windows release ZIP builder (no version changes)
```

## Development

No build step and no dependencies. Extension files load as-is.

```bash
npm test       # unit tests: providers, DNR subset, stats flush, UI helpers
npm run check  # syntax-check every script and parse the manifest
```

To verify in a browser, load the folder unpacked at `chrome://extensions/`,
then open `https://example.com/?utm_source=test&next=/home` and confirm
`utm_source` is gone while `next` remains. Open
`https://www.epicgames.com/store/en-US/?epic_affiliate=123&type=store`
and confirm both `epic_affiliate` handling and `type` preservation.

Note: `background.js` runs as a classic service worker and loads
`shared.js` with `importScripts`, because the content script and popup
pages load the same file as a classic script.

Versioning has one source of truth: `version` in `manifest.json`.
`package.json` mirrors it, and a test fails if the two drift. Bump both
in the release commit. The release workflow tags exactly the manifest
version and fails if that tag already exists; `build.ps1` only packages
the current version. Keep `shared.js` in the ZIP file lists in
`.github/workflows/release.yml` and `build.ps1`.

Releases are built by `.github/workflows/release.yml` on pushes to
`main`: it tags the manifest version, zips the extension files, and
publishes the GitHub release.

## Changelog

### v1.1.1 (27 Dec 2026)

- Dark-mode surfaces are pure neutral gray now. The previous slate
  navy read as purple-ish on dark backgrounds, so every surface,
  card, and border token in both themes dropped its blue tint while
  keeping WCAG AA contrast for text.
- New extension icon: flat graphite tile with a white shield and
  emerald check, matching the popup logo. The old red-orange broom
  clip-art with sparkles is gone.
- Screenshots regenerated from the current UI in both themes.

### v1.1.0 (27 Dec 2026)

- Rule handling now follows upstream semantics. Providers are stored and
  applied with their `urlPattern`, field rules, `rawRules`, and
  `exceptions` intact, instead of one flattened global parameter list.
  The old model stripped generic names such as `type`, `app`, and `from`
  on every site and ignored exceptions such as `cloudflare.com`, which
  broke sign-in and app loading on sites including Proton Account,
  Microsoft signup, Cloudflare Dashboard, Epic Games Store, and Teams.
- The network layer now removes only exact global click identifiers
  plus custom parameters, and skips redirect-based stripping on auth
  and app shells. The content script applies the scoped catalog.
- Fixed popup site toggle throwing after saving, and toasts staying
  off-screen.
- Statistics no longer reset on extension update, counts recorded
  during a flush are no longer lost, daily totals behind "Today" and
  "Past 7 Days" are maintained, and the always-zero Elements and
  Percentage figures are removed.
- Custom parameters, domains, and imports are validated, so one bad
  entry cannot reject the whole rule set or pollute prototypes through
  imported statistics.
- Authentication-page detection matches whole path segments, and the
  content script rebuilds its full rule state when either the upstream
  providers or the custom list changes.
- Accessibility and contrast pass on popup and options: visible focus
  rings, WCAG AA button and muted text colors, Escape closes the reset
  dialog, labeled fields, and reduced-motion support. No gradients or
  decorative color effects anywhere.
- Screenshots in this README are regenerated from the current UI.
  Release packaging ships `shared.js` as `URLSweep.zip`, versions come
  from `manifest.json` alone, and `npm test` guards consistency.
- Added `npm test` and `npm run check` (18 tests).

### v1.0.3

- Project renamed from NeatURL to URLSweep.
- Dashboard layout and metrics display fixed.
