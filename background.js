// background.js
// Service worker for URLSweep extension - handles DNR rules, stats, and upstream synchronization

importScripts("shared.js");
const { GLOBAL_DNR_PARAMS, isDomainMatch, isSafeParam, isValidParam } =
  globalThis.URLSweepShared;

// ============================================================
// Constants
// ============================================================

const CLEARURLS_DATA_URL = "https://rules2.clearurls.xyz/data.minify.json";

// DNR rule ID ranges
const BASE_TRACKER_RULE_ID_START = 1;
const ALLOWLIST_RULE_ID_START = 10000;
const CHUNK_SIZE = 100;

// Timing constants
const FETCH_INTERVAL_MS = 604800000; // 7 days in milliseconds
const REFRESH_ALARM_PERIOD_MINUTES = 1440; // 24 hours
const STATS_FLUSH_INTERVAL_MS = 30000; // 30 seconds
const STATS_RETENTION_DAYS = 30;
const FETCH_TIMEOUT_MS = 15000; // 15 second timeout for upstream fetch
const MAX_FETCH_RETRIES = 3;

// DNR priorities
const DNR_PRIORITY_TRACKER = 10;
const DNR_PRIORITY_ALLOWLIST = 100;

// Domains excluded from DNR URL stripping (prevents breaking functionality).
// The declarativeNetRequest layer runs before any content script, so these
// domains rely on the content script's in-page cleaning instead, which
// protects functional parameters through the shared SAFE_PARAMS list and
// the provider exceptions. The last entries are auth and app shells where
// even a redirect-based strip can break sign-in or app boot.
const EXCLUDED_DNR_DOMAINS = [
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "gaming.youtube.com",
  "kids.youtube.com",
  "studio.youtube.com",
  "youtu.be",
  "docs.google.com",
  "drive.google.com",
  "calendar.google.com",
  "mail.google.com",
  "accounts.google.com",
  "account.proton.me",
  "signup.live.com",
  "login.live.com",
  "dash.cloudflare.com",
  "teams.microsoft.com",
];

// ============================================================
// Module-level State
// ============================================================

/** @type {Promise<void>} */
let updateRulesPromise = Promise.resolve();

/** @type {Object<string, number>} */
let statsBuffer = {};

/** @type {number} */
let statsBufferTotal = 0;

/** @type {number} */
let lastStatsFlush = 0;

// ============================================================
// Utility Functions
// ============================================================

function compilesAsRegex(source, maxLength) {
  if (typeof source !== "string" || !source || source.length > maxLength) {
    return false;
  }
  try {
    new RegExp(source);
    return true;
  } catch (_e) {
    return false;
  }
}

function cleanStringList(value, maxItems, maxLength) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === "string" && item.length > 0 && item.length <= maxLength)
    .slice(0, maxItems);
}

/**
 * Keep only structurally valid provider entries from the upstream
 * catalog. Providers stay scoped to their urlPattern; flattening
 * their field names into one global list is what broke unrelated
 * sites whose apps use names like "type" or "app" functionally.
 * completeProvider blocking and redirection unwrapping are not
 * implemented.
 */
function sanitizeProviders(providers) {
  const out = [];
  for (const provider of Object.values(providers)) {
    if (!provider || !compilesAsRegex(provider.urlPattern, 1000)) continue;
    const clean = {
      urlPattern: provider.urlPattern,
      rules: cleanStringList(provider.rules, 200, 500),
      referralMarketing: cleanStringList(provider.referralMarketing, 100, 500),
      exceptions: cleanStringList(provider.exceptions, 60, 1000).filter((rule) =>
        compilesAsRegex(rule, 1000),
      ),
      rawRules: cleanStringList(provider.rawRules, 20, 1000).filter((rule) =>
        compilesAsRegex(rule, 1000),
      ),
    };
    if (clean.rules.length || clean.referralMarketing.length || clean.rawRules.length) {
      out.push(clean);
    }
    if (out.length >= 500) break;
  }
  return out;
}

// ============================================================
// Upstream Rule Fetching
// ============================================================

/**
 * Fetch and extract the latest tracking parameters from ClearURLs upstream
 * with retry logic and timeout.
 */
async function fetchUpstreamRules() {
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_FETCH_RETRIES; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(CLEARURLS_DATA_URL, {
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();

      if (!data || !data.providers) {
        throw new Error("Invalid upstream data format");
      }

      const upstreamProviders = sanitizeProviders(data.providers);
      if (upstreamProviders.length === 0) {
        throw new Error("Invalid upstream provider count");
      }
      clearTimeout(timeoutId);
      await chrome.storage.local.set({
        upstreamProviders,
        lastFetchTime: Date.now(),
      });
      // Drop the pre-provider flat list so stale global parameters
      // cannot be applied by any older cached state.
      await chrome.storage.local.remove("upstreamParams");
      console.log(
        `Successfully fetched ${upstreamProviders.length} providers from ClearURLs.`,
      );
      return upstreamProviders;
    } catch (error) {
      clearTimeout(timeoutId);
      lastError = error;
      console.warn(
        `Attempt ${attempt}/${MAX_FETCH_RETRIES} failed:`,
        error.message,
      );

      if (attempt < MAX_FETCH_RETRIES) {
        // Linear backoff: wait 1s after attempt 1, 2s after attempt 2.
        await new Promise((resolve) =>
          setTimeout(resolve, 1000 * attempt),
        );
      }
    }
  }

  console.error("Failed to fetch ClearURLs data:", lastError);
  // Fallback to cached providers
  const cached = await chrome.storage.local.get("upstreamProviders");
  return cached.upstreamProviders || [];
}

// ============================================================
// DNR Rule Management
// ============================================================

/**
 * Re-evaluate and apply all dynamic rules based on custom params, upstream params, and allowlist.
 */
async function _updateAllRules(forceFetch = false) {
  const data = await chrome.storage.local.get([
    "allowlist",
    "customTrackers",
    "upstreamProviders",
    "lastFetchTime",
    "isGloballyDisabled",
  ]);

  let upstreamProviders = data.upstreamProviders || [];

  // Fetch upstream if empty, forced, or older than retention period
  const shouldFetch =
    forceFetch ||
    upstreamProviders.length === 0 ||
    Date.now() - (data.lastFetchTime || 0) > FETCH_INTERVAL_MS;

  if (shouldFetch) {
    upstreamProviders = await fetchUpstreamRules();
  }

  const customTrackers = data.customTrackers || [];
  const allowlist = data.allowlist || [];
  const isGloballyDisabled = data.isGloballyDisabled || false;

  // The network layer only removes exact click-id names that are
  // tracking-only on every site (GLOBAL_DNR_PARAMS) plus the user's
  // own custom list. Domain-scoped provider rules never reach this
  // layer: it cannot evaluate their urlPatterns or exceptions, and
  // applying them globally is what broke unrelated apps. The content
  // script applies the scoped rules in-page instead.
  const safeTrackers = [
    ...new Set([...GLOBAL_DNR_PARAMS, ...customTrackers]),
  ].filter((p) => isValidParam(p) && !isSafeParam(p));

  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existingRules.map((rule) => rule.id);

  let addRules = [];
  let currentId = BASE_TRACKER_RULE_ID_START;

  // If globally disabled, skip creating tracker removal rules
  if (!isGloballyDisabled && safeTrackers.length > 0) {
    // Generate Tracker Removal Rules
    // Split into chunks due to DNR API limit of `removeParams` per rule
    for (let i = 0; i < safeTrackers.length; i += CHUNK_SIZE) {
      const chunk = safeTrackers.slice(i, i + CHUNK_SIZE);
      addRules.push({
        id: currentId++,
        priority: DNR_PRIORITY_TRACKER,
        action: {
          type: "redirect",
          redirect: {
            transform: { queryTransform: { removeParams: chunk } },
          },
        },
        condition: {
          resourceTypes: ["main_frame", "sub_frame"],
          excludedRequestDomains: EXCLUDED_DNR_DOMAINS,
        },
      });
    }
  }

  // Generate Allowlist Exclusion Rules (higher priority to override block rules)
  allowlist.forEach((domain, index) => {
    addRules.push({
      id: ALLOWLIST_RULE_ID_START + index,
      priority: DNR_PRIORITY_ALLOWLIST,
      action: { type: "allowAllRequests" },
      condition: {
        requestDomains: [domain],
        resourceTypes: ["main_frame", "sub_frame"],
      },
    });
  });

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds,
      addRules,
    });
    console.log(
      `Rules synchronized: ${addRules.length} rules total, covering ${safeTrackers.length} global parameters and ${upstreamProviders.length} scoped providers for the content layer, plus ${allowlist.length} allowed domains.`,
    );
  } catch (error) {
    console.error("Failed to update DNR rules:", error);
    if (chrome.runtime.lastError) {
      console.error("DNR API error:", chrome.runtime.lastError.message);
    }
  }
}

/**
 * Thread-safe wrapper for updateAllRules to prevent concurrent executions.
 * @param {boolean} forceFetch
 */
function updateAllRules(forceFetch = false) {
  updateRulesPromise = updateRulesPromise
    .then(() => _updateAllRules(forceFetch))
    .catch((error) => {
      console.error("Error in updateAllRules queue:", error);
    });
  return updateRulesPromise;
}

// ============================================================
// Statistics Engine with Buffered Writes
// ============================================================

/** @type {Promise<void>} */
let flushStatsPromise = Promise.resolve();

/**
 * Flush buffered stats to storage with retention policy. Runs queued so
 * concurrent flushes cannot overwrite each other's storage snapshot,
 * and only the counts captured in the snapshot are removed from the
 * buffer, so counts recorded during the storage write are not lost.
 */
async function _flushStats() {
  if (statsBufferTotal === 0 && Object.keys(statsBuffer).length === 0) {
    return;
  }
  const snapshotTotal = statsBufferTotal;
  const snapshotBuffer = { ...statsBuffer };

  try {
    const data = await chrome.storage.local.get("stats");
    const stats = data.stats || {};

    if (typeof stats.total !== "number") stats.total = 0;
    delete stats.inspected;
    stats.total += snapshotTotal;

    const dateStr = new Date().toLocaleDateString("en-CA");
    if (!stats[dateStr] || typeof stats[dateStr] !== "object") {
      stats[dateStr] = { total: 0 };
    }
    delete stats[dateStr].inspected;
    // Repair buckets written before the daily total was maintained:
    // their per-domain counts are the authoritative sum for the day.
    const legacyDomainSum = Object.entries(stats[dateStr]).reduce(
      (sum, [key, value]) =>
        key !== "total" && key !== "inspected" && typeof value === "number"
          ? sum + value
          : sum,
      0,
    );
    stats[dateStr].total =
      Math.max(stats[dateStr].total || 0, legacyDomainSum) + snapshotTotal;

    for (const [domain, count] of Object.entries(snapshotBuffer)) {
      if (domain === "total" || domain === "inspected") continue;
      stats[dateStr][domain] = (stats[dateStr][domain] || 0) + count;
    }

    // Retention policy: prune entries older than retention period
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - STATS_RETENTION_DAYS);
    const cutoffStr = cutoffDate.toLocaleDateString("en-CA");

    for (const key of Object.keys(stats)) {
      if (key !== "total" && key < cutoffStr) {
        delete stats[key];
      }
    }

    await chrome.storage.local.set({ stats });

    statsBufferTotal -= snapshotTotal;
    for (const [domain, count] of Object.entries(snapshotBuffer)) {
      statsBuffer[domain] = (statsBuffer[domain] || 0) - count;
      if (statsBuffer[domain] <= 0) delete statsBuffer[domain];
    }
    lastStatsFlush = Date.now();
  } catch (error) {
    console.error("Failed to flush stats:", error);
  }
}

function flushStats() {
  flushStatsPromise = flushStatsPromise
    .then(_flushStats)
    .catch((error) => {
      console.error("Error in flushStats queue:", error);
    });
  return flushStatsPromise;
}

/**
 * Buffer stats updates instead of writing to storage immediately.
 * @param {string} domain
 * @param {number} blockedCount
 */
function recordStats(domain, blockedCount = 0) {
  if (!domain || blockedCount <= 0) return;

  statsBufferTotal += blockedCount;
  statsBuffer[domain] = (statsBuffer[domain] || 0) + blockedCount;

  // Debounced flush to storage
  const now = Date.now();
  if (now - lastStatsFlush > STATS_FLUSH_INTERVAL_MS) {
    flushStats();
  }
}

// ============================================================
// Event Listeners
// ============================================================

// Extension install/update
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install" || details.reason === "update") {
    // Force a fresh upstream fetch; user settings and stats are kept.
    await chrome.storage.local.remove([
      "upstreamProviders",
      "upstreamParams",
      "lastFetchTime",
    ]);
  }

  const data = await chrome.storage.local.get(["allowlist", "customTrackers", "stats"]);

  const defaults = {};
  if (!data.allowlist) defaults.allowlist = [];
  if (!data.customTrackers) defaults.customTrackers = [];
  if (!data.stats) defaults.stats = { total: 0 };

  if (Object.keys(defaults).length > 0) {
    await chrome.storage.local.set(defaults);
  }

  chrome.alarms.clear("refreshUpstream");
  chrome.alarms.create("refreshUpstream", { periodInMinutes: REFRESH_ALARM_PERIOD_MINUTES });

  chrome.alarms.clear("flushStats");
  chrome.alarms.create("flushStats", { periodInMinutes: 5 });

  await updateAllRules(true);
});

// Extension startup
chrome.runtime.onStartup.addListener(() => {
  updateAllRules(false);
});

// Alarm handler
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "refreshUpstream") {
    // Daily check; _updateAllRules only fetches when data is stale.
    updateAllRules(false);
  } else if (alarm.name === "flushStats") {
    flushStats();
  }
});

// Storage change listener - debounced
let storageChangeTimer = null;
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace !== "local") return;

  clearTimeout(storageChangeTimer);
  storageChangeTimer = setTimeout(() => {
    if (
      changes.allowlist ||
      changes.customTrackers ||
      changes.upstreamProviders ||
      changes.isGloballyDisabled
    ) {
      updateAllRules(false);
    }
  }, 200);
});

// Listen to DNR stripped redirects for stats
// Requires "webRequest" permission in manifest and "<all_urls>" in host_permissions
chrome.webRequest.onBeforeRedirect.addListener(
  (details) => {
    try {
      const origUrl = new URL(details.url);
      const redirUrl = new URL(details.redirectUrl);

      if (
        origUrl.hostname === redirUrl.hostname &&
        origUrl.pathname === redirUrl.pathname
      ) {
        const origParams = Array.from(origUrl.searchParams.keys());
        const redirParams = Array.from(redirUrl.searchParams.keys());
        const removedCount = origParams.length - redirParams.length;
        if (removedCount > 0) {
          recordStats(origUrl.hostname, removedCount);
        }
      }
    } catch (_e) {
      // Ignore invalid URLs
    }
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

// Message handler
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.action === "getState") {
    chrome.storage.local
      .get(["upstreamProviders", "customTrackers", "allowlist", "isGloballyDisabled"])
      .then((data) => {
        const isAllowed = (data.allowlist || []).some((d) =>
          isDomainMatch(request.domain, d),
        );

        sendResponse({
          providers: data.upstreamProviders || [],
          customTrackers: (data.customTrackers || []).filter(
            (p) => isValidParam(p) && !isSafeParam(p),
          ),
          isAllowed: isAllowed,
          isGloballyDisabled: data.isGloballyDisabled || false,
        });
      })
      .catch((_error) => {
        sendResponse({
          providers: [],
          customTrackers: [],
          isAllowed: false,
          isGloballyDisabled: false,
        });
      });
    return true;
  }

  if (request.action === "recordStats") {
    recordStats(request.domain, request.count || 0);
    return true;
  }

  // Settings changed from the popup: apply them synchronously so an
  // immediate reload after the toggle already sees the new allowlist
  // or global state instead of racing the debounced storage listener.
  if (request.action === "syncRules") {
    updateAllRules(false).then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});