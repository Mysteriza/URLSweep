// popup.js
// Popup UI for URLSweep extension

const {
  checkDomainAllowed,
  compileProviders,
  isDomainMatch,
  purifyUrl,
} = globalThis.URLSweepShared;

function showToast(message, type) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.className = "toast show toast-" + (type || "info");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    toast.className = "toast";
  }, 2500);
}

// ============================================================
// Main
// ============================================================
document.addEventListener("DOMContentLoaded", async () => {
  const btnSettings = document.getElementById("btn-settings");
  const domainNameEl = document.getElementById("domain-name");
  const statusTextEl = document.getElementById("status-text");
  const statusIcon = document.getElementById("status-icon");
  const btnToggleSite = document.getElementById("btn-toggle-site");
  const btnToggleGlobal = document.getElementById("btn-toggle-global");
  const btnPurify = document.getElementById("btn-purify");
  const purifyInput = document.getElementById("purify-input");

  const iconCheck =
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>';
  const iconCross =
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

  btnSettings.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  // Get current active tab
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (_e) {
    domainNameEl.textContent = "Error";
    statusTextEl.textContent = "Failed to load";
    statusIcon.innerHTML = iconCross;
    return;
  }

  let currentDomain = "";
  try {
    const parsed = tab?.url ? new URL(tab.url) : null;
    if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
      currentDomain = parsed.hostname;
    }
  } catch (_e) {
    currentDomain = "";
  }

  if (!currentDomain) {
    domainNameEl.textContent = "Unsupported Page";
    statusTextEl.textContent = "URLSweep does not run here";
    statusIcon.innerHTML = iconCross;
    btnToggleSite.disabled = true;
    btnToggleGlobal.disabled = true;
    return;
  }
  domainNameEl.textContent = currentDomain;

  // Load state from storage
  let allowlist = [];
  let isGloballyDisabled = false;
  let stats = {};
  let compiledProviders = [];
  let customTrackers = new Set();

  try {
    const data = await chrome.storage.local.get([
      "allowlist",
      "isGloballyDisabled",
      "stats",
      "upstreamProviders",
      "customTrackers",
    ]);
    allowlist = data.allowlist || [];
    isGloballyDisabled = !!data.isGloballyDisabled;
    stats = data.stats || {};

    compiledProviders = compileProviders(data.upstreamProviders || []);
    customTrackers = new Set(data.customTrackers || []);
  } catch (_e) {
    showToast("Failed to load settings", "error");
  }

  let isAllowed = checkDomainAllowed(currentDomain, allowlist);

  // Calculate domain stats
  let domainTotal = 0;
  try {
    for (const dk in stats) {
      if (
        dk !== "total" &&
        dk !== "inspected" &&
        stats[dk]?.[currentDomain]
      ) {
        domainTotal += stats[dk][currentDomain];
      }
    }
  } catch (_e) {
    /* ignore */
  }
  document.getElementById("site-stats-counter").textContent = domainTotal;

  function renderState() {
    if (isGloballyDisabled) {
      statusIcon.className = "status-circle inactive";
      statusIcon.innerHTML = iconCross;
      statusTextEl.textContent = "Extension is disabled everywhere";
      btnToggleGlobal.textContent = "Resume Extension";
      btnToggleGlobal.className = "btn btn-block btn-success";
      btnToggleSite.style.display = "none";
    } else if (isAllowed) {
      statusIcon.className = "status-circle inactive";
      statusIcon.innerHTML = iconCross;
      statusTextEl.textContent = "Filter disabled for this site";
      btnToggleSite.textContent = "Enable for this website";
      btnToggleGlobal.textContent = "Pause Extension";
      btnToggleGlobal.className = "btn btn-block btn-primary";
      btnToggleSite.style.display = "block";
    } else {
      statusIcon.className = "status-circle active";
      statusIcon.innerHTML = iconCheck;
      statusTextEl.textContent = "Active on this site";
      btnToggleSite.textContent = "Disable for this website";
      btnToggleGlobal.textContent = "Pause Extension";
      btnToggleGlobal.className = "btn btn-block btn-primary";
      btnToggleSite.style.display = "block";
    }
  }

  renderState();

  // Enable/disable purify button based on tracker availability
  btnPurify.disabled = compiledProviders.length === 0 && customTrackers.size === 0;

  // Site toggle
  btnToggleSite.addEventListener("click", async () => {
    try {
      const d = await chrome.storage.local.get("allowlist");
      let curr = d.allowlist || [];
      if (isAllowed) {
        // Remove entries covering this host, including a parent domain.
        curr = curr.filter((x) => !isDomainMatch(currentDomain, x));
      } else if (!curr.includes(currentDomain)) {
        curr.push(currentDomain);
      }
      await chrome.storage.local.set({ allowlist: curr });
      await chrome.runtime
        .sendMessage({ action: "syncRules" })
        .catch(() => null);
      isAllowed = !isAllowed;
      renderState();
      chrome.tabs.reload(tab.id);
    } catch (_e) {
      showToast("Failed to toggle site filter", "error");
    }
  });

  // Global toggle
  btnToggleGlobal.addEventListener("click", async () => {
    try {
      isGloballyDisabled = !isGloballyDisabled;
      await chrome.storage.local.set({ isGloballyDisabled });
      await chrome.runtime
        .sendMessage({ action: "syncRules" })
        .catch(() => null);
      renderState();
      chrome.tabs.reload(tab.id);
    } catch (_e) {
      showToast("Failed to toggle extension state", "error");
    }
  });

  purifyInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !btnPurify.disabled) btnPurify.click();
  });

  // Purify handler
  btnPurify.addEventListener("click", async () => {
    const raw = purifyInput.value.trim();
    if (!raw) {
      showToast("Please enter a URL", "info");
      return;
    }

    btnPurify.disabled = true;
    btnPurify.textContent = "Processing...";

    try {
      const clean = purifyUrl(raw, compiledProviders, customTrackers);
      if (clean === null) {
        showToast("Invalid URL format", "error");
        return;
      }

      // Assigning through value is not HTML parsing, so no escaping needed.
      purifyInput.value = clean;

      try {
        await navigator.clipboard.writeText(clean);
        showToast("URL purified and copied!", "success");
      } catch (_e) {
        showToast("URL purified (copy failed)", "info");
      }
    } catch (_e) {
      showToast("Purify failed. Check the URL and try again.", "error");
    } finally {
      btnPurify.disabled = compiledProviders.length === 0 && customTrackers.size === 0;
      btnPurify.textContent = "Purify";
    }
  });
});