# URLSweep

A Chrome extension that removes tracking parameters from URLs, so the
links you open are clean and do not carry visitor data.

Example: `https://example.com/article?utm_source=newsletter&fbclid=abc`
becomes `https://example.com/article`.

<img width="340" alt="URLSweep popup: active status on www.example.com" src="screenshots/popup.png" />

<img width="720" alt="URLSweep settings page" src="screenshots/options.png" />

## Installation

Requires Chrome 116 or newer. Takes about 2 minutes.

1. Open the [Releases](https://github.com/Mysteriza/NeatURLs/releases) page.
2. Download `URLSweep.zip` from the latest release.
3. Extract the ZIP to a new folder, for example on your Desktop.
4. Open `chrome://extensions/` in Chrome, then turn on **Developer mode**
   (toggle in the top right corner).
5. Click **Load unpacked** and pick the extracted folder.
6. Done. The URLSweep icon appears in the Chrome toolbar. Pin it (click
   the puzzle icon in the toolbar, then pin URLSweep) to keep it handy.

For developers: clone this repository, then repeat steps 4 and 5 with the
cloned folder.

## Usage

- **Click the URLSweep icon** on any site to see its status. From the
  popup you can disable filtering for that site only, or pause the
  extension everywhere. Both buttons reload the page.
- **Clean a single link by hand:** paste it into *Manual URL Purifier*
  and click **Purify** (or press Enter). The cleaned link replaces the
  input and is copied to your clipboard.
- **Settings** (gear icon in the popup): exception list, your own
  tracker parameters, statistics, and backup.

## If a site stops working

URLSweep never touches login parameters (such as `code` and `state`) and
skips pages like `/login` and `/callback`, so sites should keep working
normally.

If a site still breaks, add it to the exception list:

1. Open the site and click the URLSweep icon.
2. Click **Disable for this website**.
3. The page reloads with no cleaning at all.

You can also manage the list on the settings page, under
**Website Allowlist**.

## Privacy

No account, no analytics, no data sent anywhere. Settings and statistics
stay on your device. The only network request is the weekly download of
the ClearURLs tracking rules.

## For developers

No build step and no external dependencies. The extension version lives
only in `version` in `manifest.json` (`package.json` must match, and a
test enforces it). Tests and syntax check:

```bash
npm test
npm run check
```

`background.js` is a classic service worker using `importScripts`
because `shared.js` is shared with the content script and popup pages.
Pushing to `main` tags the version from `manifest.json` and publishes a
Release with `URLSweep.zip`.
