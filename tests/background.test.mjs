import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function createHarness() {
  const store = {
    allowlist: [],
    customTrackers: [],
    stats: { total: 42 },
  };
  const listeners = {};
  let dynamicRules = [];
  let lastUpdate = null;
  let statsGetGate = null;

  const storageGet = async (keys) => {
    if (statsGetGate && keys === "stats") {
      const gate = statsGetGate;
      statsGetGate = null;
      await gate;
    }
    const wanted = Array.isArray(keys) ? keys : [keys];
    const out = {};
    for (const key of wanted) {
      if (key in store) out[key] = structuredClone(store[key]);
    }
    return out;
  };

  const chrome = {
    storage: {
      local: {
        get: storageGet,
        set: async (values) => {
          Object.assign(store, structuredClone(values));
        },
        remove: async (keys) => {
          for (const key of [].concat(keys)) delete store[key];
        },
      },
      onChanged: { addListener: (fn) => (listeners.storage = fn) },
    },
    runtime: {
      onInstalled: { addListener: (fn) => (listeners.installed = fn) },
      onStartup: { addListener: (fn) => (listeners.startup = fn) },
      onMessage: { addListener: (fn) => (listeners.message = fn) },
      lastError: undefined,
    },
    alarms: {
      create: () => {},
      clear: () => {},
      onAlarm: { addListener: (fn) => (listeners.alarm = fn) },
    },
    declarativeNetRequest: {
      getDynamicRules: async () => structuredClone(dynamicRules),
      updateDynamicRules: async ({ removeRuleIds, addRules }) => {
        lastUpdate = { removeRuleIds, addRules };
        dynamicRules = dynamicRules.filter(
          (rule) => !removeRuleIds.includes(rule.id),
        );
        dynamicRules.push(...structuredClone(addRules));
      },
    },
    webRequest: {
      onBeforeRedirect: { addListener: (fn) => (listeners.redirect = fn) },
    },
  };

  const sandbox = {
    console,
    chrome,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    structuredClone,
    fetch: async () => ({
      ok: true,
      json: async () => ({
        providers: {
          globalRules: {
            urlPattern: ".*",
            rules: ["(?:%3F)?utm(?:_[a-z_]*)?", "(?:%3F)?gclid"],
            referralMarketing: ["(?:%3F)?ref_?"],
            exceptions: ["^https?:\\/\\/(?:[a-z0-9-]+\\.)*?cloudflare\\.com"],
          },
          "epicgames.com": {
            urlPattern: "^https?:\\/\\/(?:[a-z0-9-]+\\.)*?epicgames\\.com",
            rules: ["epic_affiliate"],
          },
          broken: { urlPattern: "(", rules: ["x"] },
        },
      }),
    }),
    importScripts: (path) =>
      runInContext(read(path), sandbox, { filename: path }),
  };
  sandbox.globalThis = sandbox;
  createContext(sandbox);
  runInContext(read("background.js"), sandbox, { filename: "background.js" });

  return {
    store,
    listeners,
    get lastUpdate() {
      return lastUpdate;
    },
    gateNextStatsGet() {
      let release;
      statsGetGate = new Promise((resolve) => (release = resolve));
      return release;
    },
  };
}

const sendMessage = (harness, request) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), 1500);
    harness.listeners.message(request, {}, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });

test("install syncs DNR rules without protected OAuth parameters", async () => {
  const harness = createHarness();
  await harness.listeners.installed({ reason: "install" });

  const removeParams =
    harness.lastUpdate.addRules[0].action.redirect.transform.queryTransform
      .removeParams;
  assert.ok(removeParams.includes("utm_source"));
  assert.ok(removeParams.includes("fbclid"));
  assert.equal(removeParams.includes("code"), false);
  assert.equal(removeParams.includes("state"), false);
  // Domain-scoped provider parameters never reach the global DNR layer.
  assert.equal(removeParams.includes("epic_affiliate"), false);
  // Providers are stored scoped, with invalid patterns dropped.
  assert.equal(harness.store.upstreamProviders.length, 2);
  assert.equal(harness.store.upstreamParams, undefined);
  // Stats seeded before install survive the install handler.
  assert.equal(harness.store.stats.total, 42);

  // getState hands scoped providers plus custom trackers to content.
  const state = await sendMessage(harness, {
    action: "getState",
    domain: "www.epicgames.com",
  });
  assert.equal(state.providers.length, 2);
  assert.deepEqual(state.customTrackers, []);
});

test("syncRules applies allowlist changes before the popup reloads", async () => {
  const harness = createHarness();
  await harness.listeners.installed({ reason: "install" });
  harness.store.allowlist = ["example.com"];
  const response = await sendMessage(harness, { action: "syncRules" });
  assert.equal(response.ok, true);
  const allowRule = harness.lastUpdate.addRules.find(
    (rule) => rule.action.type === "allowAllRequests",
  );
  assert.ok(allowRule);
  assert.equal(allowRule.condition.requestDomains.length, 1);
  assert.equal(allowRule.condition.requestDomains[0], "example.com");
});

test("update does not reset existing stats", async () => {
  const harness = createHarness();
  await harness.listeners.installed({ reason: "update" });
  assert.equal(harness.store.stats.total, 42);
});

test("flush keeps counts recorded while the flush is in flight", async () => {
  const harness = createHarness();
  const release = harness.gateNextStatsGet();
  sendMessage(harness, {
    action: "recordStats",
    domain: "example.com",
    count: 2,
  });
  harness.listeners.alarm({ name: "flushStats" });
  // Let the gated flush reach its storage read, then record more.
  for (let i = 0; i < 5; i++) await tick();
  sendMessage(harness, {
    action: "recordStats",
    domain: "example.com",
    count: 3,
  });
  release();
  for (let i = 0; i < 10; i++) await tick();
  harness.listeners.alarm({ name: "flushStats" });
  for (let i = 0; i < 10; i++) await tick();

  assert.equal(harness.store.stats.total, 47);
  const today = new Date().toLocaleDateString("en-CA");
  assert.equal(harness.store.stats[today].total, 5);
  assert.equal(harness.store.stats[today]["example.com"], 5);
});
