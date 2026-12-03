// The sites Deti Bridge knows: the Deti plugin / provider id each one signs in, its cookie domains (what a session needs, the same
// set the plugin's local bridge accepts) and the tab hosts that mean "this tab is that site".
export const SITES = [
  {
    id: "google-flow",
    server: "deti/google-flow-mcp",
    title: "Google Flow",
    home: "labs.google",
    domains: ["google.com", "labs.google", "flow.google.com"],
    tabHosts: ["labs.google", "flow.google.com"],
  },
  {
    id: "muse-ai",
    server: "deti/muse-ai-mcp",
    title: "Muse AI",
    home: "meta.ai",
    domains: ["muse.ai", "meta.ai", "meta.com", "facebook.com"],
    tabHosts: ["muse.ai", "agent.meta.ai", "meta.ai"],
  },
];

export function hostMatchesDomain(hostname, domain) {
  if (!hostname || !domain) return false;
  const host = hostname.toLowerCase();
  const normalized = domain.replace(/^\./, "").toLowerCase();
  return host === normalized || host.endsWith(`.${normalized}`);
}

/** The site a tab's host belongs to (null: none Deti Bridge knows). */
export function siteForHost(hostname) {
  if (!hostname) return null;
  return SITES.find((s) => (s.tabHosts || s.domains).some((d) => hostMatchesDomain(hostname, d))) ?? null;
}

/** Keep only the cookies of a site's domains (a cookie store may hand back neighbours). */
export function cookiesForSite(site, cookies) {
  return (Array.isArray(cookies) ? cookies : []).filter((c) => c && typeof c.domain === "string" && site.domains.some((d) => hostMatchesDomain(c.domain.replace(/^\./, ""), d)));
}
