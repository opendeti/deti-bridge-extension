// Deti on this machine: where its admin server listens (http://127.0.0.1:<port>, 7979 unless the person set another) and the public
// session key it serves at GET /api/bridge/session-key. «Connect» seals a site's cookies to that key and posts the sealed text to
// POST /api/bridge/session; Deti opens it and hands the cookies to the provider's runtime itself. Nothing goes to a runtime directly,
// and nothing leaves 127.0.0.1.
//
// The key is trusted on first use: it is kept, and a different key served later is not used until the person accepts it (a Deti
// whose data was reset makes a new key; a program squatting the port would serve its own).
import { parseDetiKey } from "./session-seal.js";

/** Where Deti's admin server listens when its port was not changed (DETI_WEB_PORT). */
export const DEFAULT_DETI_BASE = "http://127.0.0.1:7979";
export const SESSION_KEY_PATH = "/api/bridge/session-key";
export const SESSION_PATH = "/api/bridge/session";

/** A Deti address on this machine, normalised ("http://127.0.0.1:<port>"); null for anything else. */
export function normalizeDetiBase(text) {
  const v = String(text ?? "").trim().replace(/\/+$/, "");
  const m = /^(?:http:\/\/)?(?:127\.0\.0\.1|localhost):(\d{1,5})$/i.exec(v);
  if (!m) return null;
  const port = Number(m[1]);
  return port >= 1 && port <= 65_535 ? `http://127.0.0.1:${port}` : null;
}

/**
 * Find Deti on this machine: the saved address first, then the default one. Returns { base, key, fingerprint, changed } (changed:
 * the key differs from the one trusted before) or null. `fetchJson(url)` answers the parsed JSON or throws.
 */
export async function findLocalDeti({ saved, fetchJson }) {
  const bases = [...new Set([normalizeDetiBase(saved?.base), DEFAULT_DETI_BASE].filter(Boolean))];
  for (const base of bases) {
    try {
      const answer = await fetchJson(`${base}${SESSION_KEY_PATH}`);
      const parsed = await parseDetiKey(answer?.key);
      return { base, key: parsed.key, fingerprint: parsed.fingerprint, changed: Boolean(saved?.key) && saved.key !== parsed.key };
    } catch {
      // not Deti there, or not running: try the next address
    }
  }
  return null;
}
