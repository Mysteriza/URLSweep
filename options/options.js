// options.js

document.addEventListener("DOMContentLoaded", async () => {
  const { isSafeParam, isValidParam, normalizeDomain } =
    globalThis.URLSweepShared;
  // ============================================================
  // DOM Elements
  // ============================================================

  const allowlistInput = document.getElementById("allowlist-input");
  const allowlistForm = document.getElementById("allowlist-form");
  const allowlistEl = document.getElementById("allowlist");
  const allowlistEmpty = document.getElementById("allowlist-empty");

  const customParamsInput = document.getElementById("custom-params-input");
  const customParamsForm = document.getElementById("custom-params-form");
  const customParamsListEl = document.getElementById("custom-params-list");
  const customParamsEmpty = document.getElementById("custom-params-empty");

  const btnExport = document.getElementById("btn-export");
  const btnImport = document.getElementById("btn-import");

  const template = document.getElementById("list-item-template");

  // ============================================================
  // Initial Data Load
  // ============================================================

  // Dynamically set version badge
  const manifest = chrome.runtime.getManifest();
  document.getElementById("version-badge").textContent = `v${manifest.version}`;

  // Load Initial Data
  const {
    allowlist = [],
    customTrackers = [],
    stats = {},
    lastFetchTime: storedFetchTime = null,
  } = await chrome.storage.local.get([
    "allowlist",
    "customTrackers",
    "stats",
    "lastFetchTime",
  ]);

  // Local state (mutable)
  let currentAllowlist = [...allowlist];
  let currentCustomTrackers = [...customTrackers];
  let currentStats = { ...stats };
  let lastFetchTime = storedFetchTime;

  // ============================================================
  // Notification Helper
  // ============================================================

  /**
   * Show a non-blocking notification banner in the options page.
   * @param {string} message
   * @param {boolean} isError
   */
  function showImportNotification(message, isError = false) {
    // Remove any existing notification
    const existing = document.getElementById("import-notification");
    if (existing) existing.remove();

    const notification = document.createElement("div");
    notification.id = "import-notification";
    notification.className =
      "import-notification" + (isError ? " import-notification-error" : "");
    notification.setAttribute("role", isError ? "alert" : "status");
    notification.textContent = message;
    document.body.appendChild(notification);

    setTimeout(() => {
      if (notification.parentNode) notification.remove();
    }, 3000);
  }

  // ============================================================
  // Render Functions
  // ============================================================

  /**
   * Render allowlist and custom tracker lists.
   */
  const renderLists = () => {
    // Render Allowlist
    allowlistEl.innerHTML = "";
    if (currentAllowlist.length === 0) {
      allowlistEmpty.classList.remove("hidden");
    } else {
      allowlistEmpty.classList.add("hidden");
      currentAllowlist.forEach((domain) => {
        const row = template.content.cloneNode(true);
        row.querySelector(".item-text").textContent = domain;
        row
          .querySelector(".btn-delete")
          .addEventListener("click", () => removeAllowlist(domain));
        allowlistEl.appendChild(row);
      });
    }

    // Render Custom Params
    customParamsListEl.innerHTML = "";
    if (currentCustomTrackers.length === 0) {
      customParamsEmpty.classList.remove("hidden");
    } else {
      customParamsEmpty.classList.add("hidden");
      currentCustomTrackers.forEach((param) => {
        const row = template.content.cloneNode(true);
        row.querySelector(".item-text").textContent = param;
        row
          .querySelector(".btn-delete")
          .addEventListener("click", () => removeCustomParam(param));
        customParamsListEl.appendChild(row);
      });
    }
  };

  /**
   * Render statistics dashboard.
   */
  const renderStats = () => {
    const elUpdated = document.getElementById("stat-updated");
    const elTotal = document.getElementById("stat-total");
    const elToday = document.getElementById("stat-today");
    const elWeek = document.getElementById("stat-week");

    if (lastFetchTime && elUpdated) {
      const d = new Date(lastFetchTime);
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      elUpdated.textContent = `Last updated: ${hh}:${mm}`;
    } else if (elUpdated) {
      elUpdated.textContent = `Last updated: Unknown`;
    }

    const tBlocked = currentStats.total || 0;
    if (elTotal) elTotal.textContent = tBlocked.toLocaleString();

    // Daily buckets store their own total. Buckets from older versions
    // may only carry per-domain counts, so fall back to summing them.
    const dayTotal = (bucket) => {
      if (!bucket || typeof bucket !== "object") return 0;
      if (typeof bucket.total === "number" && bucket.total > 0) {
        return bucket.total;
      }
      return Object.entries(bucket).reduce(
        (sum, [key, value]) =>
          key !== "total" && key !== "inspected" && typeof value === "number"
            ? sum + value
            : sum,
        0,
      );
    };

    const todayStr = new Date().toLocaleDateString("en-CA");
    if (elToday) elToday.textContent = dayTotal(currentStats[todayStr]).toLocaleString();

    let weekTotal = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      weekTotal += dayTotal(currentStats[d.toLocaleDateString("en-CA")]);
    }
    if (elWeek) elWeek.textContent = weekTotal.toLocaleString();
  };

  /**
   * Save current state to storage.
   */
  const saveState = async () => {
    await chrome.storage.local.set({
      allowlist: currentAllowlist,
      customTrackers: currentCustomTrackers,
    });
    renderLists();
    renderStats();
  };

  // ============================================================
  // Event Handlers
  // ============================================================

  /**
   * Add domain to allowlist.
   */
  allowlistForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const domain = normalizeDomain(allowlistInput.value);

    if (!domain) {
      showImportNotification("Enter a valid domain, for example example.com.", true);
      return;
    }
    if (!currentAllowlist.includes(domain)) {
      currentAllowlist.push(domain);
      await saveState();
      allowlistInput.value = "";
    }
  });

  /**
   * Add custom tracker parameters.
   */
  customParamsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const params = customParamsInput.value
      .split(/[\n,]+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);

    const invalid = params.filter((p) => !isValidParam(p));
    const protectedParams = params.filter(
      (p) => isValidParam(p) && isSafeParam(p),
    );
    const usable = params.filter(
      (p) => isValidParam(p) && !isSafeParam(p),
    );

    let added = false;
    usable.forEach((param) => {
      if (!currentCustomTrackers.includes(param)) {
        currentCustomTrackers.push(param);
        added = true;
      }
    });

    if (invalid.length > 0) {
      showImportNotification(
        `Skipped invalid parameter(s): ${invalid.slice(0, 5).join(", ")}. Use letters, numbers, _ - . only.`,
        true,
      );
    } else if (protectedParams.length > 0) {
      showImportNotification(
        `Skipped protected parameter(s): ${protectedParams.slice(0, 5).join(", ")}. These are needed for login or page function.`,
        true,
      );
    }

    if (added) {
      await saveState();
      customParamsInput.value = "";
    }
  });

  /**
   * Remove domain from allowlist.
   */
  const removeAllowlist = async (domain) => {
    currentAllowlist = currentAllowlist.filter((d) => d !== domain);
    await saveState();
  };

  /**
   * Remove custom tracker parameter.
   */
  const removeCustomParam = async (param) => {
    currentCustomTrackers = currentCustomTrackers.filter((p) => p !== param);
    await saveState();
  };

  // ============================================================
  // Backup & Restore with Validation
  // ============================================================

  /**
   * Export backup file.
   */
  btnExport.addEventListener("click", () => {
    const backupData = {
      allowlist: currentAllowlist,
      customTrackers: currentCustomTrackers,
      stats: currentStats,
      exportedAt: new Date().toISOString(),
    };

    const blob = new Blob([JSON.stringify(backupData, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `urlsweep_backup_${new Date().toISOString().split("T")[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  /**
   * Import backup file with validation.
   */
  btnImport.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (file.size > 1000000) {
      showImportNotification("Backup file is larger than 1 MB.", true);
      e.target.value = "";
      return;
    }

    try {
      const text = await file.text();
      const importedData = JSON.parse(text);

      if (Array.isArray(importedData.allowlist)) {
        const validDomains = importedData.allowlist
          .slice(0, 1000)
          .map((d) => normalizeDomain(d))
          .filter(Boolean);
        currentAllowlist = [...new Set([...currentAllowlist, ...validDomains])];
      }

      if (Array.isArray(importedData.customTrackers)) {
        const validParams = importedData.customTrackers
          .slice(0, 1000)
          .filter((p) => isValidParam(p) && !isSafeParam(p));
        currentCustomTrackers = [
          ...new Set([...currentCustomTrackers, ...validParams]),
        ];
      }

      // Merge stats, accepting only the total counter and YYYY-MM-DD
      // day buckets. Other keys, including prototype-polluting names,
      // are ignored.
      if (importedData.stats && typeof importedData.stats === "object") {
        const mergedStats = { ...currentStats };
        const dayKey = /^\d{4}-\d{2}-\d{2}$/;
        const usableNumber = (v) =>
          typeof v === "number" && Number.isFinite(v) && v >= 0;

        for (const key of Object.keys(importedData.stats)) {
          const value = importedData.stats[key];
          if (key === "total" && usableNumber(value)) {
            mergedStats.total = (mergedStats.total || 0) + value;
          } else if (dayKey.test(key) && value && typeof value === "object") {
            if (!mergedStats[key] || typeof mergedStats[key] !== "object") {
              mergedStats[key] = { total: 0 };
            }
            for (const subKey of Object.keys(value)) {
              const subValue = value[subKey];
              if (!usableNumber(subValue)) continue;
              if (subKey === "total") {
                mergedStats[key].total = (mergedStats[key].total || 0) + subValue;
              } else {
                const domain = normalizeDomain(subKey);
                if (domain) {
                  mergedStats[key][domain] =
                    (mergedStats[key][domain] || 0) + subValue;
                }
              }
            }
          }
        }

        await chrome.storage.local.set({ stats: mergedStats });
        currentStats = mergedStats;
      }

      await saveState();
      showImportNotification("Backup successfully imported!");
    } catch (error) {
      console.error("Import error:", error);
      showImportNotification("Invalid backup file formatting.", true);
    } finally {
      e.target.value = ""; // Reset file input
    }
  });

  // ============================================================
  // Storage Change Listener (sync across tabs/popup)
  // ============================================================

  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== "local") return;

    if (changes.allowlist) {
      currentAllowlist = [...(changes.allowlist.newValue || [])];
      renderLists();
    }

    if (changes.customTrackers) {
      currentCustomTrackers = [...(changes.customTrackers.newValue || [])];
      renderLists();
    }

    if (changes.stats) {
      currentStats = { ...(changes.stats.newValue || {}) };
      renderStats();
    }

    if (changes.lastFetchTime) {
      lastFetchTime = changes.lastFetchTime.newValue || null;
      renderStats();
    }
  });

  // ============================================================
  // Reset Stats Modal
  // ============================================================

  const resetModal = document.getElementById("reset-modal");
  const btnResetStats = document.getElementById("btn-reset-stats");
  const btnModalCancel = document.getElementById("btn-modal-cancel");

  const closeResetModal = () => {
    resetModal.classList.remove("active");
    btnResetStats.focus();
  };

  btnResetStats.addEventListener("click", () => {
    resetModal.classList.add("active");
    btnModalCancel.focus();
  });

  btnModalCancel.addEventListener("click", closeResetModal);

  resetModal.addEventListener("click", (e) => {
    if (e.target === resetModal) closeResetModal();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && resetModal.classList.contains("active")) {
      closeResetModal();
    }
  });

  document
    .getElementById("btn-modal-confirm")
    .addEventListener("click", async () => {
      await chrome.storage.local.set({ stats: { total: 0 } });
      currentStats = { total: 0 };
      closeResetModal();
      renderStats();
    });

  // ============================================================
  // Initial Render
  // ============================================================

  renderLists();
  renderStats();
});
