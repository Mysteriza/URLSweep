import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
runInThisContext(readFileSync(join(root, "shared.js"), "utf8"));
const {
  GLOBAL_DNR_PARAMS,
  compileProviders,
  stripProviderParams,
  purifyUrl,
  isValidParam,
  isSafeParam,
} = globalThis.URLSweepShared;

const epicProvider = {
  urlPattern: "^https?:\\/\\/(?:[a-z0-9-]+\\.)*?epicgames\\.com",
  rules: ["epic_affiliate", "epic_gameId"],
};
const globalProvider = {
  urlPattern: ".*",
  rules: ["(?:%3F)?utm(?:_[a-z_]*)?", "(?:%3F)?fbclid"],
  referralMarketing: ["(?:%3F)?ref_?", "(?:%3F)?referrer"],
  exceptions: [
    "^https?:\\/\\/(?:[a-z0-9-]+\\.)*?(?:cloudflare\\.com)\\b",
  ],
};
const amazonProvider = {
  urlPattern: "^https?:\\/\\/(?:[a-z0-9-]+\\.)*?amazon\\.com",
  rawRules: ["\\/ref=[^/?]*"],
  rules: ["qid"],
};

test("provider rules only apply on matching domains", () => {
  const providers = compileProviders([epicProvider]);
  const onEpic = new URL(
    "https://www.epicgames.com/store/p/x?epic_affiliate=1&type=store",
  );
  assert.equal(stripProviderParams(onEpic, providers, new Set()), 1);
  assert.equal(onEpic.searchParams.has("epic_affiliate"), false);
  assert.equal(onEpic.searchParams.get("type"), "store");

  const elsewhere = new URL("https://example.com/?epic_affiliate=1");
  assert.equal(stripProviderParams(elsewhere, providers, new Set()), 0);
  assert.equal(elsewhere.searchParams.get("epic_affiliate"), "1");
});

test("global provider exception domains keep their parameters", () => {
  const providers = compileProviders([globalProvider]);
  const dash = new URL("https://dash.cloudflare.com/?utm_source=x&from=login");
  assert.equal(stripProviderParams(dash, providers, new Set()), 0);
  assert.equal(dash.searchParams.get("utm_source"), "x");

  const normal = new URL("https://example.com/?utm_source=x&fbclid=y&ref=abc");
  assert.equal(stripProviderParams(normal, providers, new Set()), 3);
  assert.equal(normal.search, "");
});

test("raw rules rewrite the URL path segment", () => {
  const providers = compileProviders([amazonProvider]);
  const url = new URL("https://www.amazon.com/dp/B001/ref=sr_1_1?qid=9&keywords=tea");
  const removed = stripProviderParams(url, providers, new Set());
  assert.ok(removed >= 2);
  assert.equal(url.pathname, "/dp/B001");
  assert.equal(url.searchParams.has("qid"), false);
  assert.equal(url.searchParams.get("keywords"), "tea");
});

test("custom parameters apply everywhere, protected ones never", () => {
  const providers = compileProviders([{ ...epicProvider, rules: ["code", "epic_affiliate"] }]);
  const url = new URL("https://www.epicgames.com/?code=abc&mytrk=1&epic_affiliate=2");
  const removed = stripProviderParams(url, providers, new Set(["mytrk"]));
  assert.equal(removed, 2);
  assert.equal(url.searchParams.get("code"), "abc");
});

test("auth federation parameters are protected", () => {
  for (const param of ["wctx", "wreply", "wa", "login_hint", "prompt"]) {
    assert.equal(isSafeParam(param), true, param);
  }
});

test("purify applies only matching providers", () => {
  const providers = compileProviders([epicProvider, globalProvider]);
  assert.equal(
    purifyUrl("epicgames.com/store?epic_affiliate=1&utm_source=x&type=p", providers, new Set()),
    "https://epicgames.com/store?type=p",
  );
  assert.equal(
    purifyUrl("https://example.com/?epic_affiliate=1", providers, new Set()),
    "https://example.com/?epic_affiliate=1",
  );
});

test("DNR global subset contains only exact tracking click ids", () => {
  assert.ok(GLOBAL_DNR_PARAMS.length >= 20);
  for (const param of GLOBAL_DNR_PARAMS) {
    assert.equal(isValidParam(param), true, param);
    assert.equal(isSafeParam(param), false, param);
    assert.equal(param, param.toLowerCase(), param);
  }
  for (const banned of ["ref", "type", "app", "from", "source", "code", "state"]) {
    assert.equal(GLOBAL_DNR_PARAMS.includes(banned), false, banned);
  }
  for (const needed of ["utm_source", "fbclid", "gclid", "msclkid", "dclid"]) {
    assert.ok(GLOBAL_DNR_PARAMS.includes(needed), needed);
  }
});
