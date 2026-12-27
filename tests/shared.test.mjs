import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

runInThisContext(read("shared.js"));
const {
  SAFE_PARAMS,
  isDomainMatch,
  isSafeParam,
  isValidParam,
  normalizeDomain,
  compileProviders,
  stripProviderParams,
  purifyUrl,
} = globalThis.URLSweepShared;

test("safe params are lowercase and cover OAuth callbacks", () => {
  for (const param of SAFE_PARAMS) {
    assert.equal(param, param.toLowerCase(), param);
  }
  for (const param of [
    "code", "state", "access_token", "session_id", "rtoken",
    "email_token", "resetToken", "twoFA",
  ]) {
    assert.equal(isSafeParam(param), true, param);
  }
  assert.equal(isSafeParam("utm_source"), false);
});

test("only shared.js defines the safe parameter list", () => {
  for (const rel of [
    "background.js", "content.js", "popup/popup.js", "options/options.js",
  ]) {
    const source = read(rel);
    assert.ok(source.includes("URLSweepShared"), rel);
    assert.equal(source.includes("const SAFE_PARAMS"), false, rel);
    assert.equal(source.includes("const AUTH_SAFE_PARAMS"), false, rel);
  }
});

test("version is consistent between manifest and package.json", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const pkg = JSON.parse(read("package.json"));
  assert.equal(manifest.version, pkg.version);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
});

test("manifest loads shared.js before every consumer", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.equal(manifest.background.type, undefined);
  assert.deepEqual(manifest.content_scripts[0].js, ["shared.js", "content.js"]);
  assert.ok(read("popup/popup.html").indexOf("shared.js") < read("popup/popup.html").indexOf("popup.js"));
  assert.ok(read("options/options.html").indexOf("shared.js") < read("options/options.html").indexOf("options.js"));
  assert.ok(read("background.js").startsWith("// background.js\n// Service worker") || read("background.js").includes('importScripts("shared.js")'));
});

test("domain matching is suffix-aware", () => {
  assert.equal(isDomainMatch("www.example.com", "example.com"), true);
  assert.equal(isDomainMatch("example.com", "example.com"), true);
  assert.equal(isDomainMatch("badexample.com", "example.com"), false);
  assert.equal(isDomainMatch("", "example.com"), false);
});

test("parameter and domain validation", () => {
  assert.equal(isValidParam("utm_source"), true);
  assert.equal(isValidParam("fbclid"), true);
  assert.equal(isValidParam("a b"), false);
  assert.equal(isValidParam("a&b=1"), false);
  assert.equal(isValidParam(""), false);
  assert.equal(isValidParam("x".repeat(129)), false);

  assert.equal(normalizeDomain("https://WWW.Example.com/path?q=1"), "www.example.com");
  assert.equal(normalizeDomain("example.com/login"), "example.com");
  assert.equal(normalizeDomain("*.example.com"), "example.com");
  assert.equal(normalizeDomain("not a domain"), null);
  assert.equal(normalizeDomain("javascript:alert(1)"), null);
  assert.equal(normalizeDomain(""), null);
});

test("stripProviderParams removes custom query and hash trackers, keeps safe params", () => {
  const url = new URL("https://example.com/?utm_source=x&code=abc&v=123#fbclid=y&section=2");
  const custom = new Set(["utm_source", "fbclid", "code", "v"]);
  assert.equal(stripProviderParams(url, [], custom), 2);
  assert.equal(url.searchParams.get("code"), "abc");
  assert.equal(url.searchParams.get("v"), "123");
  assert.equal(url.searchParams.has("utm_source"), false);
  assert.equal(url.hash, "#section=2");
});

test("purifyUrl only accepts http(s) and strips hash trackers", () => {
  const providers = compileProviders([
    { urlPattern: ".*", rules: ["(?:%3F)?gclid"] },
  ]);
  assert.equal(
    purifyUrl("example.com/page?gclid=1&q=x", providers, new Set()),
    "https://example.com/page?q=x",
  );
  assert.equal(
    purifyUrl("https://example.com/#gclid=1", providers, new Set()),
    "https://example.com/",
  );
  assert.equal(purifyUrl("javascript:alert(1)", providers, new Set()), null);
  assert.equal(purifyUrl("ftp://example.com/?gclid=1", providers, new Set()), null);
  assert.equal(purifyUrl("", providers, new Set()), null);
});
