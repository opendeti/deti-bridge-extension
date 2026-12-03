import { MAX_SESSION_CHARS, parseDetiKey, SealError, sealSession } from "./session-seal.js";
import { cookiesForSite, hostMatchesDomain, siteForHost, SITES } from "./sites.js";

const PORTS = Array.from({ length: 20 }, (_, index) => 37421 + index);

const KNOWN_PLUGINS = Object.fromEntries(
  SITES.map((site) => [site.server, { pluginId: site.id, pluginTitle: site.title, domains: site.domains, tabHosts: site.tabHosts }]),
);

/** A message of the extension's own locales (_locales/<lang>/messages.json). */
const msg = (key, subs) => chrome.i18n?.getMessage(key, subs) || key;

const statusElement = document.querySelector("#status");
const tabHintElement = document.querySelector("#tabHint");
const domainMetaElement = document.querySelector("#domainMeta");
const pluginListWrap = document.querySelector("#pluginListWrap");
const pluginListElement = document.querySelector("#pluginList");
const connectButton = document.querySelector("#connect");
const refreshButton = document.querySelector("#refresh");
const accountInput = document.querySelector("#accountId");
const pendingChipsElement = document.querySelector("#pendingAccountChips");
const profileInput = document.querySelector("#profileLabel");

let discoveredBridges = [];
let selectedPort = null;
let activeTabHostname = "";

function setStatus(message, state = "") {
  statusElement.textContent = message;
  statusElement.className = `status ${state}`.trim();
}

function entryMatchesActiveTab(entry, hostname) {
  if (!hostname) return false;
  const fallback = Object.values(KNOWN_PLUGINS).find((item) => item.pluginId === entry.pluginId);
  const hosts = fallback?.tabHosts?.length ? fallback.tabHosts : entry.domains;
  return hosts.some((domain) => hostMatchesDomain(hostname, domain));
}

function detectKnownPluginForTab(hostname) {
  const site = siteForHost(hostname);
  return site ? KNOWN_PLUGINS[site.server] : null;
}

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

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    return await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeBridgeEntry(port, status) {
  const fallback = KNOWN_PLUGINS[status?.server] || {};
  const domains =
    Array.isArray(status?.domains) && status.domains.length > 0
      ? status.domains.filter((item) => typeof item === "string" && item.trim().length > 0)
      : fallback.domains || [];

  return {
    port,
    status,
    pluginId: status?.pluginId || fallback.pluginId || status?.server || `plugin-${port}`,
    pluginTitle: status?.pluginTitle || fallback.pluginTitle || status?.server || `Deti Plugin (${port})`,
    domains,
  };
}

async function discoverAllBridges(hostname) {
  const probes = await Promise.all(
    PORTS.map(async (port) => {
      try {
        const response = await fetchWithTimeout(`http://127.0.0.1:${port}/status`);
        if (!response.ok) return null;
        const status = await response.json();
        if (!status || typeof status !== "object" || status.running === false) return null;
        const entry = normalizeBridgeEntry(port, status);
        return {
          ...entry,
          matchesCurrentTab: entryMatchesActiveTab(entry, hostname),
        };
      } catch {
        return null;
      }
    }),
  );

  return probes
    .filter(Boolean)
    .sort((left, right) => {
      if (left.matchesCurrentTab !== right.matchesCurrentTab) {
        return left.matchesCurrentTab ? -1 : 1;
      }
      const leftWaiting = Boolean(left.status.waitingForBrowser);
      const rightWaiting = Boolean(right.status.waitingForBrowser);
      if (leftWaiting !== rightWaiting) return leftWaiting ? -1 : 1;
      const timeDiff =
        Date.parse(right.status.connectionRequestedAt || 0) -
        Date.parse(left.status.connectionRequestedAt || 0);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return left.port - right.port;
    });
}

async function collectCookiesForDomains(domains) {
  if (!Array.isArray(domains) || domains.length === 0) return [];
  const groups = await Promise.all(
    domains.map((domain) => chrome.cookies.getAll({ domain }).catch(() => [])),
  );
  const deduped = new Map();
  for (const cookie of groups.flat()) {
    deduped.set(`${cookie.storeId}|${cookie.domain}|${cookie.path}|${cookie.name}`, cookie);
  }
  return [...deduped.values()];
}

function getSelectedBridge() {
  return discoveredBridges.find((entry) => entry.port === selectedPort) || discoveredBridges[0] || null;
}

function renderPluginList() {
  pluginListElement.textContent = "";
  if (discoveredBridges.length === 0) {
    pluginListWrap.hidden = true;
    return;
  }

  pluginListWrap.hidden = false;
  for (const entry of discoveredBridges) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `plugin-item${entry.port === selectedPort ? " selected" : ""}`;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(entry.port === selectedPort));

    const main = document.createElement("div");
    main.className = "plugin-main";

    const name = document.createElement("div");
    name.className = "plugin-name";
    name.textContent = entry.pluginTitle;

    const portLabel = document.createElement("div");
    portLabel.className = "plugin-port";
    portLabel.textContent = `127.0.0.1:${entry.port}`;

    main.append(name, portLabel);

    const badges = document.createElement("div");
    badges.className = "plugin-badges";

    if (entry.matchesCurrentTab) {
      const tabBadge = document.createElement("span");
      tabBadge.className = "badge tab-match";
      tabBadge.textContent = "This tab";
      badges.append(tabBadge);
    }

    const badge = document.createElement("span");
    if (entry.status.queuedSession) {
      badge.className = "badge sent";
      badge.textContent = "Sent";
    } else if (entry.status.waitingForBrowser) {
      badge.className = "badge waiting";
      badge.textContent = "Waiting";
    } else {
      badge.className = "badge";
      badge.textContent = "Ready";
    }

    badges.append(badge);
    item.append(main, badges);
    item.addEventListener("click", () => {
      selectedPort = entry.port;
      renderPluginList();
      void updateSelectedBridgeView();
    });
    pluginListElement.append(item);
  }
}

function renderPendingAccountChips(active) {
  pendingChipsElement.textContent = "";
  const pendingAccounts = Array.isArray(active?.status?.pendingAccounts)
    ? active.status.pendingAccounts
    : Array.isArray(active?.status?.pendingAccountIds)
      ? active.status.pendingAccountIds.map((accountId) => ({ accountId }))
      : [];

  if (pendingAccounts.length === 0) {
    pendingChipsElement.hidden = true;
    accountInput.placeholder = "Auto-match waiting account (or e.g. work)";
    return;
  }

  pendingChipsElement.hidden = false;
  const firstId = pendingAccounts[0]?.accountId;
  accountInput.placeholder = `Auto-match: ${firstId} (or enter another ID)`;
  const currentValue = accountInput.value.trim().toLowerCase();

  for (const item of pendingAccounts) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `chip-btn${currentValue === item.accountId ? " selected" : ""}`;
    chip.textContent = item.label ? `${item.accountId} (${item.label})` : item.accountId;
    chip.addEventListener("click", () => {
      accountInput.value = item.accountId;
      if (item.label && !profileInput.value.trim()) {
        profileInput.value = item.label;
      }
      renderPendingAccountChips(active);
    });
    pendingChipsElement.append(chip);
  }
}

async function updateSelectedBridgeView() {
  const active = getSelectedBridge();
  renderPendingAccountChips(active);
  if (!active) {
    domainMetaElement.hidden = true;
    connectButton.textContent = "Connect Plugin";
    connectButton.disabled = true;
    setStatus(
      "No local Deti MCP plugin is listening on 127.0.0.1:37421–37440. Start the MCP plugin or ask Deti to connect an account, then click Refresh.",
      "error",
    );
    return;
  }

  selectedPort = active.port;

  if (active.domains.length === 0) {
    domainMetaElement.hidden = true;
    connectButton.textContent = `Connect ${active.pluginTitle}`;
    connectButton.disabled = true;
    setStatus(
      `${active.pluginTitle} (port ${active.port}) did not advertise any cookie domains.`,
      "error",
    );
    return;
  }

  const cookies = await collectCookiesForDomains(active.domains);
  domainMetaElement.hidden = false;
  domainMetaElement.textContent = `Domains: ${active.domains.join(", ")} · ${cookies.length} cookie(s) found in this browser profile`;

  if (active.status.queuedSession) {
    setStatus(
      `${active.pluginTitle} already received a queued session on port ${active.port}. Click Connect again to send a fresh session if needed.`,
      "ready",
    );
    connectButton.textContent = `Reconnect ${active.pluginTitle}`;
    connectButton.disabled = cookies.length === 0;
    return;
  }

  if (cookies.length === 0) {
    setStatus(
      `No signed-in cookies found for ${active.pluginTitle} in this Chrome/Edge profile. Sign in to ${active.domains[0]} in a tab here first.`,
      "error",
    );
    connectButton.textContent = `Connect ${active.pluginTitle}`;
    connectButton.disabled = true;
    return;
  }

  setStatus(
    active.status.waitingForBrowser
      ? `${active.pluginTitle} is waiting for your browser session on port ${active.port}. Click Connect below.`
      : `${active.pluginTitle} is ready on port ${active.port}. Click Connect to transfer your session.`,
    "ready",
  );
  connectButton.textContent = `Connect ${active.pluginTitle}`;
  connectButton.disabled = false;
}

function renderTabHint() {
  const expected = detectKnownPluginForTab(activeTabHostname);
  if (!expected) {
    tabHintElement.hidden = true;
    tabHintElement.textContent = "";
    return;
  }

  const found = discoveredBridges.some((entry) => entry.pluginId === expected.pluginId);
  if (found) {
    tabHintElement.hidden = true;
    tabHintElement.textContent = "";
    return;
  }

  tabHintElement.hidden = false;
  tabHintElement.textContent =
    `This tab is ${expected.pluginTitle} (${activeTabHostname}), but its local Deti Bridge port is not listening yet. ` +
    `Restart/update the ${expected.pluginTitle} MCP plugin in Deti (or start bridge login), then click Refresh.`;
}

async function initialize() {
  connectButton.disabled = true;
  setStatus("Scanning local Deti MCP plugins…");
  activeTabHostname = await getActiveTabHostname();
  discoveredBridges = await discoverAllBridges(activeTabHostname);
  selectedPort = discoveredBridges[0]?.port ?? null;
  // no Deti plugin on this machine: «Another machine» is the likely way, so it comes first
  document.body.classList.toggle("remote-first", discoveredBridges.length === 0);
  renderPluginList();
  renderTabHint();
  await updateSelectedBridgeView();
}

refreshButton.addEventListener("click", () => {
  void initialize().then(renderCopySection);
});

connectButton.addEventListener("click", async () => {
  const active = getSelectedBridge();
  if (!active) {
    setStatus("No running Deti MCP plugin selected.", "error");
    return;
  }

  connectButton.disabled = true;
  connectButton.textContent = `Connecting ${active.pluginTitle}…`;
  setStatus(`Reading ${active.pluginTitle} cookies from this browser profile…`);

  try {
    const cookies = await collectCookiesForDomains(active.domains);
    if (!cookies.length) {
      throw new Error(
        `No session cookies found for ${active.pluginTitle} (${active.domains.join(", ")}) in this profile.`,
      );
    }

    const customLabel = profileInput.value.trim();
    const rawAccountId = accountInput.value.trim().toLowerCase();
    const accountId = /^[a-z0-9][a-z0-9_-]{0,47}$/.test(rawAccountId) ? rawAccountId : undefined;
    if (rawAccountId && !accountId) {
      throw new Error("Account ID must be 1-48 lowercase letters, digits, underscores, or hyphens.");
    }

    const response = await fetchWithTimeout(`http://127.0.0.1:${active.port}/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pluginId: active.pluginId,
        ...(accountId ? { accountId } : {}),
        cookies,
        browser: navigator.userAgent,
        profile: customLabel || "Chrome",
      }),
    });

    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || `${active.pluginTitle} rejected the browser session.`);
    }

    active.status.queuedSession = !result.waitingRequestClaimed;
    active.status.waitingForBrowser = false;
    renderPluginList();

    setStatus(
      result.waitingRequestClaimed
        ? `Connected! ${result.cookieCount} cookies transferred to ${active.pluginTitle} (port ${active.port}).`
        : `Session queued (${result.cookieCount} cookies) for ${active.pluginTitle} (port ${active.port}). Return to Deti to continue.`,
      "ready",
    );
    connectButton.textContent = "Session sent";
    connectButton.disabled = false;
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), "error");
    connectButton.disabled = false;
    connectButton.textContent = `Try ${active.pluginTitle} again`;
  }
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
    const stored = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY];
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
    await renderCopySection();
  } catch (error) {
    setCopyStatus(msg(error instanceof SealError && error.reason === "noCrypto" ? "errorNoCrypto" : "errorBadKey"), "error");
  }
});
pairChangeButton.addEventListener("click", () => renderPairing(true));
pairCancelButton.addEventListener("click", () => renderPairing(false));

async function siteCookies(site) {
  return cookiesForSite(site, await collectCookiesForDomains(site.domains));
}

const formatSize = (chars) => `${(chars / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`;

async function copySession(site, button) {
  if (!paired) {
    renderPairing(true);
    setCopyStatus(msg("errorNotPaired"), "error");
    return;
  }
  button.disabled = true;
  setCopyStatus(msg("copyReading", [site.title]));
  try {
    const sealed = await sealSession({
      detiKey: paired.key,
      site: site.id,
      cookies: await siteCookies(site),
      browser: navigator.userAgent,
      profile: profileInput.value.trim() || "Chrome",
    });
    await navigator.clipboard.writeText(sealed.text);
    const until = new Date(sealed.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    setCopyStatus(msg("copyDone", [site.title, formatSize(sealed.text.length), until]), "ready");
  } catch (error) {
    const reason = error instanceof SealError ? error.reason : "";
    const key = { noCookies: "errorNoCookies", tooLarge: "errorTooLarge", badKey: "errorBadKey", noCrypto: "errorNoCrypto" }[reason] ?? "errorCopy";
    setCopyStatus(msg(key, [site.title, site.home, formatSize(MAX_SESSION_CHARS)]), "error");
  } finally {
    button.disabled = false;
  }
}

async function renderCopySection() {
  const counts = await Promise.all(SITES.map((site) => siteCookies(site).then((list) => list.length).catch(() => 0)));
  siteListElement.textContent = "";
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
    button.textContent = msg("copySession");
    button.disabled = !counts[index];
    button.addEventListener("click", () => void copySession(site, button));
    row.append(main, button);
    siteListElement.append(row);
  });
}

function localizePage() {
  for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = msg(element.dataset.i18n);
  for (const element of document.querySelectorAll("[data-i18n-placeholder]")) element.placeholder = msg(element.dataset.i18nPlaceholder);
}

localizePage();
void initialize().then(async () => {
  await loadPairing();
  renderPairing();
  await renderCopySection();
});
