import { findLocalDeti, normalizeDetiBase, SESSION_PATH } from "./local-deti.js";
import { MAX_SESSION_CHARS, parseDetiKey, SealError, sealSession } from "./session-seal.js";
import { cookiesForSite, hostMatchesDomain, SITES } from "./sites.js";

/** A message of the extension's own locales (_locales/<lang>/messages.json). */
const msg = (key, subs) => chrome.i18n?.getMessage(key, subs) || key;

/** The account label a sealed session carries (the runtime keeps it as the browser profile's name). */
const PROFILE = "Chrome";
/** Deti opens the seal, signs the account in and hands the cookies over: give it time. */
const CONNECT_TIMEOUT_MS = 60_000;
const LOOKUP_TIMEOUT_MS = 1500;

let activeTabHostname = "";

async function getActiveTabHostname() {
  try {
    if (!chrome?.tabs?.query) return "";
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const rawUrl = tabs?.[0]?.url;
    if (!rawUrl) return "";
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.hostname.toLowerCase() : "";
  } catch {
    return "";
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = LOOKUP_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

async function storageGet(name) {
  try { return (await chrome.storage.local.get(name))[name] ?? null; } catch { return null; }
}

async function collectCookiesForDomains(domains) {
  if (!Array.isArray(domains) || domains.length === 0) return [];
  const groups = await Promise.all(domains.map((domain) => chrome.cookies.getAll({ domain }).catch(() => [])));
  const deduped = new Map();
  for (const cookie of groups.flat()) deduped.set(`${cookie.storeId}|${cookie.domain}|${cookie.path}|${cookie.name}`, cookie);
  return [...deduped.values()];
}

async function siteCookies(site) {
  return cookiesForSite(site, await collectCookiesForDomains(site.domains));
}

const formatSize = (chars) => `${(chars / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`;

/** The message key of a sealing error (the same for Connect and Copy). */
const sealErrorKey = (error, fallback) =>
  ({ noCookies: "errorNoCookies", tooLarge: "errorTooLarge", badKey: "errorBadKey", noCrypto: "errorNoCrypto" })[error instanceof SealError ? error.reason : ""] ?? fallback;

/** One row per site: its name, how many cookies this profile has for it, and one action button. */
function renderSiteRows(container, counts, label, onPress, enabled) {
  container.textContent = "";
  SITES.forEach((site, index) => {
    const row = document.createElement("div");
    row.className = `site-row${site.tabHosts.some((host) => hostMatchesDomain(activeTabHostname, host)) ? " current" : ""}`;
    const main = document.createElement("div");
    main.className = "plugin-main";
    const name = document.createElement("div");
    name.className = "plugin-name";
    name.textContent = site.title;
    const meta = document.createElement("div");
    meta.className = "plugin-port";
    meta.textContent = counts[index] ? msg("siteCookies", [String(counts[index]), site.home]) : msg("siteSignedOut", [site.home]);
    main.append(name, meta);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary-btn";
    button.textContent = label;
    button.disabled = !counts[index] || !enabled;
    button.addEventListener("click", () => void onPress(site, button));
    row.append(main, button);
    container.append(row);
  });
}

const cookieCounts = () => Promise.all(SITES.map((site) => siteCookies(site).then((list) => list.length).catch(() => 0)));

// ───────────── «Connect»: Deti on this machine ─────────────
// Deti Bridge finds Deti's admin server on 127.0.0.1 (./local-deti.js), reads its public session key (no pairing needed), seals the
// site's cookies to it and posts the sealed text to Deti. Deti opens it and signs the account in; nothing goes to a runtime directly.

const LOCAL_STORE_KEY = "localDeti";
const localLeadElement = document.querySelector("#localLead");
const localTrustRow = document.querySelector("#localTrustRow");
const localTrustButton = document.querySelector("#localTrust");
const addressForm = document.querySelector("#addressForm");
const addressInput = document.querySelector("#detiAddress");
const localSitesElement = document.querySelector("#localSites");
const statusElement = document.querySelector("#status");
const refreshButton = document.querySelector("#refresh");

/** Deti on this machine as last found: { base, key, fingerprint, changed } or null. */
let local = null;

function setStatus(message, state = "") {
  statusElement.hidden = !message;
  statusElement.textContent = message;
  statusElement.className = `status ${state}`.trim();
}

async function fetchJson(url) {
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

async function findLocal() {
  local = await findLocalDeti({ saved: await storageGet(LOCAL_STORE_KEY), fetchJson });
  // the first key seen is kept; a different one waits for the person (renderLocal)
  if (local && !local.changed) await chrome.storage.local.set({ [LOCAL_STORE_KEY]: { base: local.base, key: local.key } }).catch(() => {});
}

function renderLocal(counts) {
  const ready = Boolean(local && !local.changed);
  const port = local ? new URL(local.base).port : "";
  localLeadElement.textContent = !local
    ? msg("localMissing")
    : local.changed
      ? msg("localKeyChanged", [port, local.fingerprint])
      : msg("localFound", [port, local.fingerprint]);
  localTrustRow.hidden = !local?.changed;
  addressForm.hidden = Boolean(local);
  // no Deti on this machine: «Another machine» is the likely way, so it comes first
  document.body.classList.toggle("remote-first", !local);
  renderSiteRows(localSitesElement, counts, msg("connect"), connectSite, ready);
}

async function connectSite(site, button) {
  if (!local || local.changed) return;
  button.disabled = true;
  setStatus(msg("connectSending", [site.title]));
  try {
    const sealed = await sealSession({ detiKey: local.key, site: site.id, cookies: await siteCookies(site), browser: navigator.userAgent, profile: PROFILE });
    const response = await fetchWithTimeout(`${local.base}${SESSION_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session: sealed.text }),
    }, CONNECT_TIMEOUT_MS);
    const answer = await response.json().catch(() => ({}));
    if (response.ok && answer.ok === true) setStatus(msg("connectDone", [site.title]), "ready");
    else setStatus(typeof answer.error === "string" && answer.error ? answer.error : msg("connectFailed", [site.title]), "error");
  } catch (error) {
    setStatus(msg(sealErrorKey(error, "connectFailed"), [site.title, site.home, formatSize(MAX_SESSION_CHARS)]), "error");
  } finally {
    button.disabled = false;
  }
}

localTrustButton.addEventListener("click", async () => {
  if (!local) return;
  await chrome.storage.local.set({ [LOCAL_STORE_KEY]: { base: local.base, key: local.key } }).catch(() => {});
  local = { ...local, changed: false };
  renderLocal(await cookieCounts());
});

addressForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const base = normalizeDetiBase(addressInput.value);
  if (!base) { setStatus(msg("errorBadAddress"), "error"); return; }
  const saved = await storageGet(LOCAL_STORE_KEY);
  await chrome.storage.local.set({ [LOCAL_STORE_KEY]: { ...(saved ?? {}), base } }).catch(() => {});
  setStatus("");
  await refresh();
});

// ───────────── «Copy session»: for a Deti on another machine ─────────────
// The Deti key (public) is pasted here once and kept in this browser's extension storage. «Copy session» seals one site's cookies
// to it and puts the text on the clipboard; the text is never shown and never logged.

const STORE_KEY = "detiKey";
const pairedElement = document.querySelector("#paired");
const pairedFingerprintElement = document.querySelector("#pairedFingerprint");
const pairFormElement = document.querySelector("#pairForm");
const detiKeyInput = document.querySelector("#detiKey");
const pairChangeButton = document.querySelector("#pairChange");
const pairCancelButton = document.querySelector("#pairCancel");
const siteListElement = document.querySelector("#siteList");
const copyStatusElement = document.querySelector("#copyStatus");

let paired = null;

function setCopyStatus(message, state = "") {
  copyStatusElement.hidden = !message;
  copyStatusElement.textContent = message;
  copyStatusElement.className = `status ${state}`.trim();
}

async function loadPairing() {
  try {
    const stored = await storageGet(STORE_KEY);
    paired = stored && typeof stored.key === "string" ? await parseDetiKey(stored.key) : null;
  } catch {
    paired = null;
  }
}

function renderPairing(editing = false) {
  const showForm = editing || !paired;
  pairFormElement.hidden = !showForm;
  pairedElement.hidden = showForm;
  pairCancelButton.hidden = !paired;
  if (paired) pairedFingerprintElement.textContent = paired.fingerprint;
  if (showForm) detiKeyInput.value = "";
}

pairFormElement.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const parsed = await parseDetiKey(detiKeyInput.value);
    await chrome.storage.local.set({ [STORE_KEY]: { key: parsed.key } });
    paired = parsed;
    renderPairing();
    setCopyStatus(msg("pairSaved", [parsed.fingerprint]), "ready");
  } catch (error) {
    setCopyStatus(msg(error instanceof SealError && error.reason === "noCrypto" ? "errorNoCrypto" : "errorBadKey"), "error");
  }
});
pairChangeButton.addEventListener("click", () => renderPairing(true));
pairCancelButton.addEventListener("click", () => renderPairing(false));

async function copySession(site, button) {
  if (!paired) {
    renderPairing(true);
    setCopyStatus(msg("errorNotPaired"), "error");
    return;
  }
  button.disabled = true;
  setCopyStatus(msg("copyReading", [site.title]));
  try {
    const sealed = await sealSession({ detiKey: paired.key, site: site.id, cookies: await siteCookies(site), browser: navigator.userAgent, profile: PROFILE });
    await navigator.clipboard.writeText(sealed.text);
    const until = new Date(sealed.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    setCopyStatus(msg("copyDone", [site.title, formatSize(sealed.text.length), until]), "ready");
  } catch (error) {
    setCopyStatus(msg(sealErrorKey(error, "errorCopy"), [site.title, site.home, formatSize(MAX_SESSION_CHARS)]), "error");
  } finally {
    button.disabled = false;
  }
}

// ───────────── the page ─────────────

function localizePage() {
  for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = msg(element.dataset.i18n);
  for (const element of document.querySelectorAll("[data-i18n-placeholder]")) element.placeholder = msg(element.dataset.i18nPlaceholder);
}

async function refresh() {
  refreshButton.disabled = true;
  try {
    activeTabHostname = await getActiveTabHostname();
    const [counts] = await Promise.all([cookieCounts(), findLocal(), loadPairing()]);
    renderLocal(counts);
    renderPairing();
    renderSiteRows(siteListElement, counts, msg("copySession"), copySession, true);
  } finally {
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener("click", () => {
  setStatus("");
  setCopyStatus("");
  void refresh();
});

localizePage();
void refresh();
