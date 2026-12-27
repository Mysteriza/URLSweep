// shared.js
// Single source of truth for rules shared by the service worker, the
// content script, the popup, and the options page. Loaded before each
// consumer (importScripts in background.js, a manifest content_script
// entry, and a <script> tag in popup/options pages), so it must stay a
// classic script with no imports or exports.

(function () {
  "use strict";

  // Parameters that must never be stripped, even when a rule list
  // contains them. Covers OAuth and federation fields (including the
  // Microsoft ws-federation round-trip pair wctx/wreply), prefilled
  // login hints, plus functional parameters (search, paging, language,
  // YouTube playback) whose removal breaks the destination page. All
  // entries are lowercase; lookups lowercase the candidate key first.
  const SAFE_PARAMS = new Set([
    "v", "t", "list", "index", "pp", "s",
    "q", "search", "page", "sort", "filter",
    "lang", "hl", "gl",
    "code", "state", "scope", "redirect_uri", "response_type",
    "client_id", "client_secret", "grant_type", "access_token",
    "token_type", "refresh_token", "expires_in", "id_token",
    "session", "session_id", "token", "rtoken",
    "auth", "callback", "return_to",
    "next", "continue", "destination", "goto",
    "username", "password", "twofa", "mfa", "verify",
    "reset_token", "resettoken", "verification_code",
    "email_token",
    "wa", "wctx", "wreply", "login_hint", "prompt",
  ]);

  // Exact parameter names that only ever carry click tracking, derived
  // from the upstream globalRules provider. These are the only names
  // the declarativeNetRequest layer removes, because that layer runs
  // before any page logic and cannot evaluate per-site exceptions.
  // Everything else is cleaned by the content script, which applies
  // provider urlPatterns and exceptions exactly like ClearURLs.
  const GLOBAL_DNR_PARAMS = Object.freeze([
    "utm_source", "utm_medium", "utm_campaign", "utm_term",
    "utm_content", "utm_id",
    "mtm_campaign", "mtm_keyword", "mtm_source", "mtm_medium",
    "mtm_content", "mtm_cid", "mtm_group", "mtm_creative",
    "ga_source", "ga_medium", "ga_campaign", "ga_term", "ga_content",
    "fbclid", "fb_source", "fb_ref",
    "gclid", "dclid", "msclkid", "twclid", "yclid", "srsltid",
    "rb_clickid", "wickedid",
    "mc_cid", "mc_eid", "mc_tc", "mkt_tok", "cmpid",
    "_ga", "_gl", "_hsenc", "_openstat",
    "__hsfp", "__hssc", "__hstc", "__twitter_impression",
    "igshid", "os_ehash", "ceneo_spo",
    "ml_subscriber", "ml_subscriber_hash",
    "vero_id", "vero_conv", "oly_anon_id", "oly_enc_id",
  ]);

  // Path segments that mark an authentication page. Auth pages are
  // left alone by the content script; the declarativeNetRequest layer
  // protects them through SAFE_PARAMS and its excluded domains.
  const AUTH_PATH_PATTERNS = [
    "/login", "/signin", "/signup", "/register", "/auth",
    "/oauth", "/authorize", "/callback", "/verify", "/verify-email",
    "/forgot-password", "/reset-password", "/two-factor", "/2fa",
    "/mfa", "/session", "/sso",
  ];

  const PARAM_PATTERN = /^[a-zA-Z0-9_.-]+$/;
  const DOMAIN_PATTERN =
    /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

  function isDomainMatch(hostname, pattern) {
    if (!hostname || !pattern) return false;
    return hostname === pattern || hostname.endsWith("." + pattern);
  }

  function checkDomainAllowed(domain, allowlist) {
    if (!domain || !allowlist || allowlist.length === 0) return false;
    return allowlist.some((d) => isDomainMatch(domain, d));
  }

  function isSafeParam(key) {
    return typeof key === "string" && SAFE_PARAMS.has(key.toLowerCase());
  }

  function isValidParam(param) {
    return (
      typeof param === "string" &&
      param.length >= 1 &&
      param.length <= 128 &&
      PARAM_PATTERN.test(param)
    );
  }

  // Accept a bare domain or a full URL and return a bare hostname,
  // or null when the input is not a plausible hostname.
  function normalizeDomain(input) {
    if (typeof input !== "string") return null;
    let domain = input.trim().toLowerCase();
    if (!domain || /\s/.test(domain)) return null;

    if (domain.includes("://")) {
      try {
        domain = new URL(domain).hostname;
      } catch (_e) {
        return null;
      }
    } else if (/^[a-z][a-z0-9+.-]*:/.test(domain) && !domain.split(":")[0].includes(".") && domain.split(":")[0] !== "localhost") {
      // A scheme-like prefix without "//" (javascript:, data:, https:)
      // is not a domain. Host and port use a dotted host or localhost.
      return null;
    } else {
      domain = domain.split(/[/ ?#]/)[0].split(":")[0];
    }

    domain = domain.replace(/^\*\./, "").replace(/\.$/, "");
    return DOMAIN_PATTERN.test(domain) ? domain : null;
  }

  // ---- Provider rules (ClearURLs catalog semantics) ----
  //
  // Each provider scopes its field rules to URLs matching its
  // urlPattern regex, unless an exception regex matches, in which
  // case the URL is left completely alone. Field rules are regexes
  // matched against the whole parameter name; a leading "(?:%3F)?"
  // segment (an encoded "?" in the upstream pattern) is dropped.

  function compilePattern(source, global) {
    if (typeof source !== "string" || !source || source.length > 1000) {
      return null;
    }
    try {
      return new RegExp(source, global ? "g" : "");
    } catch (_e) {
      return null;
    }
  }

  function compileFieldRegex(rule) {
    if (typeof rule !== "string" || !rule || rule.length > 500) return null;
    const source = rule.startsWith("(?:%3F)?") ? rule.slice(8) : rule;
    try {
      return new RegExp("^(?:" + source + ")$");
    } catch (_e) {
      return null;
    }
  }

  // Compile raw provider objects from storage into regex form.
  // Providers with an invalid urlPattern are dropped entirely.
  function compileProviders(providers) {
    if (!Array.isArray(providers)) return [];
    const compiled = [];
    for (const provider of providers) {
      if (!provider || typeof provider.urlPattern !== "string") continue;
      const pattern = compilePattern(provider.urlPattern, false);
      if (!pattern) continue;
      const fields = [...(provider.rules || []), ...(provider.referralMarketing || [])]
        .map(compileFieldRegex)
        .filter(Boolean);
      const raw = (provider.rawRules || [])
        .map((rule) => compilePattern(rule, true))
        .filter(Boolean);
      if (fields.length === 0 && raw.length === 0) continue;
      const exceptions = (provider.exceptions || [])
        .map((rule) => compilePattern(rule, false))
        .filter(Boolean);
      compiled.push({ pattern, exceptions, fields, raw });
    }
    return compiled;
  }

  function providerMatchesUrl(compiledProvider, urlString) {
    return (
      compiledProvider.pattern.test(urlString) &&
      !compiledProvider.exceptions.some((re) => re.test(urlString))
    );
  }

  // Remove parameters from a URL object: provider field rules for
  // providers matching the URL, raw URL regexes for the same
  // providers, and the user's custom set (global by design). Safe
  // parameters are always kept. Returns the number of distinct
  // parameters removed, counting an applied raw rewrite as one.
  function stripProviderParams(url, compiledProviders, customTrackers) {
    const providers = compiledProviders || [];
    const custom = customTrackers || new Set();
    const urlString = url.toString();
    const matched = providers.filter((p) => providerMatchesUrl(p, urlString));

    // Raw rules rewrite the serialized URL (for example Amazon's
    // /ref=... path segment). Apply them only when the result stays
    // on the same origin.
    let rawApplied = false;
    let working = urlString;
    for (const provider of matched) {
      for (const re of provider.raw) {
        const next = working.replace(re, "");
        if (next !== working) {
          working = next;
          rawApplied = true;
        }
      }
    }
    if (rawApplied) {
      try {
        const reparsed = new URL(working);
        if (reparsed.origin === url.origin) {
          url.pathname = reparsed.pathname;
          url.search = reparsed.search;
          url.hash = reparsed.hash;
        } else {
          rawApplied = false;
        }
      } catch (_e) {
        rawApplied = false;
      }
    }

    const removed = new Set();
    const shouldRemove = (key) =>
      !isSafeParam(key) &&
      (custom.has(key) || matched.some((p) => p.fields.some((re) => re.test(key))));

    const collectRemoval = (params) => {
      const toDelete = [];
      params.forEach((_v, key) => {
        if (shouldRemove(key)) toDelete.push(key);
      });
      toDelete.forEach((key) => {
        params.delete(key);
        removed.add(key);
      });
    };

    collectRemoval(url.searchParams);

    if (url.hash.includes("=")) {
      const hashParams = new URLSearchParams(url.hash.substring(1));
      collectRemoval(hashParams);
      if (hashParams.toString() !== url.hash.substring(1)) {
        url.hash = hashParams.toString() ? "#" + hashParams.toString() : "";
      }
    }

    return removed.size + (rawApplied ? 1 : 0);
  }

  // Clean a user-pasted URL for the popup purifier. Returns null for
  // anything that is not an http(s) URL.
  function purifyUrl(urlString, compiledProviders, customTrackers) {
    if (typeof urlString !== "string") return null;
    let candidate = urlString.trim();
    if (!candidate || candidate.length > 10000) return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
      candidate = "https://" + candidate;
    }

    try {
      const url = new URL(candidate);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      stripProviderParams(url, compiledProviders, customTrackers);
      return url.toString();
    } catch (_e) {
      return null;
    }
  }

  globalThis.URLSweepShared = Object.freeze({
    SAFE_PARAMS,
    GLOBAL_DNR_PARAMS,
    AUTH_PATH_PATTERNS,
    isDomainMatch,
    checkDomainAllowed,
    isSafeParam,
    isValidParam,
    normalizeDomain,
    compileProviders,
    stripProviderParams,
    purifyUrl,
  });
})();
