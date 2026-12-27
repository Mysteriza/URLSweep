// content.js
// Content script - SPA URL cleaning with retry messaging

const {
  AUTH_PATH_PATTERNS,
  checkDomainAllowed,
  compileProviders,
  isValidParam,
  stripProviderParams,
} = globalThis.URLSweepShared;

// ============================================================
// State
// ============================================================

/** @type {Array<object>} compiled upstream providers */
let compiledProviders = [];
/** @type {Set<string>} */
let customTrackers = new Set();

function hasRules() {
  return compiledProviders.length > 0 || customTrackers.size > 0;
}
let isGloballyDisabled = false;
let isAllowedOnDomain = false;
let isInitialized = false;

/** @type {number|null} */
let urlCheckIntervalId = null;
let initGeneration = 0;

/** @type {string} */
let lastCheckedUrl = "";

/** @type {number|null} */
let navigationTimeout = null;
/** @type {number|null} */
let storageChangeTimeout = null;

// ============================================================
// Utilities
// ============================================================

// Match whole path segments only, so paths such as /author or
// /blog/auth-tips are not mistaken for authentication pages.
function isAuthPage() {
  const pathname = window.location.pathname.toLowerCase();
  return AUTH_PATH_PATTERNS.some(
    (pattern) =>
      pathname === pattern ||
      pathname.startsWith(pattern + "/") ||
      pathname.includes(pattern + "/") ||
      pathname.endsWith(pattern),
  );
}

/**
 * Send message with retry. Returns null on failure.
 */
function postMessage(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
      } else {
        resolve(response);
      }
    });
  });
}

// ============================================================
// Interval / Lifecycle
// ============================================================

function startUrlCheck() {
  stopUrlCheck();
  urlCheckIntervalId = setInterval(() => {
    if (!isInitialized || isGloballyDisabled || isAllowedOnDomain) return;
    if (window.location.href !== lastCheckedUrl) {
      lastCheckedUrl = window.location.href;
      cleanCurrentUrl();
    }
  }, 1000);
}

function stopUrlCheck() {
  if (urlCheckIntervalId !== null) {
    clearInterval(urlCheckIntervalId);
    urlCheckIntervalId = null;
  }
}

// ============================================================
// Core
// ============================================================

async function init() {
  const gen = ++initGeneration;
  const host = window.location.hostname;

  if (!host) {
    isAllowedOnDomain = true;
    isInitialized = true;
    stopUrlCheck();
    return;
  }

  lastCheckedUrl = window.location.href;

  try {
    const resp = await postMessage({ action: "getState", domain: host });
    if (gen !== initGeneration) return;

    if (resp) {
      isGloballyDisabled = !!resp.isGloballyDisabled;
      isAllowedOnDomain = !!resp.isAllowed;
      compiledProviders = compileProviders(resp.providers || []);
      customTrackers = new Set(
        (resp.customTrackers || []).filter((p) => isValidParam(p)),
      );
    }
  } catch (_e) {
    // Will retry on navigation
  }

  isInitialized = true;

  if (!isGloballyDisabled && !isAllowedOnDomain && hasRules()) {
    cleanCurrentUrl();
    startUrlCheck();
  } else {
    stopUrlCheck();
  }
}

function cleanCurrentUrl() {
  if (!isInitialized || isGloballyDisabled || isAllowedOnDomain || !hasRules()) {
    return;
  }

  if (isAuthPage()) return;

  try {
    const url = new URL(window.location.href);
    const removed = stripProviderParams(url, compiledProviders, customTrackers);
    if (removed === 0) return;

    try {
      window.history.replaceState(null, "", url.toString());
    } catch (_e) {
      return;
    }

    postMessage({
      action: "recordStats",
      domain: window.location.hostname,
      count: removed,
    }).catch(() => {});
  } catch (_e) {
    // Ignore
  }
}

// ============================================================
// Event Listeners
// ============================================================

// Navigation API
if (window.navigation) {
  window.navigation.addEventListener("navigate", () => {
    if (!isInitialized || isGloballyDisabled || isAllowedOnDomain) return;
    clearTimeout(navigationTimeout);
    navigationTimeout = setTimeout(cleanCurrentUrl, 200);
  });
}

// Popstate
window.addEventListener("popstate", () => {
  if (!isInitialized || isGloballyDisabled || isAllowedOnDomain) return;
  setTimeout(cleanCurrentUrl, 50);
});

// Hash change
window.addEventListener("hashchange", () => {
  if (!isInitialized || isGloballyDisabled || isAllowedOnDomain) return;
  setTimeout(cleanCurrentUrl, 50);
});

// Page visibility
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopUrlCheck();
  } else if (
    isInitialized &&
    !isGloballyDisabled &&
    !isAllowedOnDomain &&
    hasRules()
  ) {
    startUrlCheck();
  }
});

// Unload cleanup
window.addEventListener("pagehide", stopUrlCheck);

// Storage listener (debounced)
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace !== "local") return;

  clearTimeout(storageChangeTimeout);
  storageChangeTimeout = setTimeout(async () => {
    if (changes.isGloballyDisabled) {
      isGloballyDisabled = !!changes.isGloballyDisabled.newValue;
      if (isGloballyDisabled) stopUrlCheck();
      else if (isInitialized && !isAllowedOnDomain && hasRules()) {
        startUrlCheck();
      }
    }

    if (changes.allowlist) {
      const host = window.location.hostname;
      isAllowedOnDomain = checkDomainAllowed(host, changes.allowlist.newValue);
      if (isAllowedOnDomain) stopUrlCheck();
      else if (isInitialized && !isGloballyDisabled && hasRules()) {
        startUrlCheck();
      }
    }

    if (changes.upstreamProviders || changes.customTrackers) {
      // Re-read both: a change to one does not carry the other.
      const data = await chrome.storage.local.get([
        "upstreamProviders",
        "customTrackers",
      ]);
      compiledProviders = compileProviders(data.upstreamProviders || []);
      customTrackers = new Set(
        (data.customTrackers || []).filter((p) => isValidParam(p)),
      );
      if (
        isInitialized &&
        !isGloballyDisabled &&
        !isAllowedOnDomain &&
        hasRules()
      ) {
        startUrlCheck();
      }
    }

    cleanCurrentUrl();
  }, 100);
});

// Start
init();