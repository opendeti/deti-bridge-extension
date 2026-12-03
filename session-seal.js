// «Copy session»: a site's signed-in cookies sealed to one Deti's key, as text to paste on that Deti's admin page from another
// machine. Only that Deti can open it, only for that site, once, within 10 minutes. Mirrors deti-agent
// src/media-library/session-seal.ts byte for byte:
//
//   text      = "deti-session.v1." + site + "." + base64url(keyId (8) || ephPub (32) || nonce (12) || ciphertext || tag (16))
//   keyId     = SHA-256(detiPub)[0..8]
//   shared    = X25519(ephPriv, detiPub)
//   key       = HKDF-SHA256(ikm = shared, salt = ephPub || detiPub, info = "deti-session-v1", 32 bytes)
//   ct, tag   = AES-256-GCM(key, nonce, plaintext = deflate-raw(UTF-8 JSON), aad = UTF-8("deti-session.v1." + site + ".") || keyId || ephPub)
//   JSON      = { v: 1, site, iat, exp, id, cookies, browser, profile }   times in ms, exp = iat + 10 minutes, id random
//
// The Deti key is public (it only lets this Bridge seal *to* that Deti). Nothing here logs or shows the cookies or the text.
// Works in the popup (WebCrypto X25519: Chrome / Edge / Brave 133+) and in Node 22 for the tests.

export const SESSION_PREFIX = "deti-session.v1.";
export const KEY_PREFIX = "deti-key.v1.";
export const SESSION_INFO = "deti-session-v1";
export const SESSION_TTL_MS = 10 * 60_000;
/** Deti refuses longer text; the Bridge stops before copying it. */
export const MAX_SESSION_CHARS = 131_072;

const SITE = /^[a-z][a-z0-9-]{1,39}$/;
const SAME_SITE = new Set(["no_restriction", "lax", "strict", "unspecified"]);
const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new SealError("noCrypto");
  return s;
};

export class SealError extends Error {
  /** @param {"badKey" | "noCrypto" | "noCookies" | "tooLarge" | "badSite"} reason */
  constructor(reason) { super(reason); this.reason = reason; }
}

export function toBase64Url(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function fromBase64Url(text) {
  const b = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Read a Deti key as the admin page shows it ("deti-key.v1.<43 chars>"). Returns the key and its fingerprint (what the admin page
 * shows next to it, to compare by eye). Throws SealError("badKey") for anything else.
 */
export async function parseDetiKey(text) {
  const v = String(text ?? "").replace(/\s+/g, "");
  if (!v.startsWith(KEY_PREFIX)) throw new SealError("badKey");
  const body = v.slice(KEY_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(body)) throw new SealError("badKey");
  const raw = fromBase64Url(body);
  if (raw.length !== 32) throw new SealError("badKey");
  try { await subtle().importKey("raw", raw, { name: "X25519" }, true, []); }
  catch (e) { if (e instanceof SealError) throw e; throw new SealError("badKey"); }
  const digest = new Uint8Array(await subtle().digest("SHA-256", raw));
  return { key: v, fingerprint: toBase64Url(digest.subarray(0, 8)) };
}

/** Only the fields a Deti runtime takes, and only cookies that have not expired. */
export function packCookies(cookies, now = Date.now()) {
  const out = [];
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || typeof c.name !== "string" || typeof c.value !== "string" || typeof c.domain !== "string" || !c.name) continue;
    if (typeof c.expirationDate === "number" && c.expirationDate * 1000 < now) continue;
    out.push({
      name: c.name, value: c.value, domain: c.domain,
      ...(typeof c.path === "string" ? { path: c.path } : {}),
      ...(typeof c.hostOnly === "boolean" ? { hostOnly: c.hostOnly } : {}),
      ...(typeof c.secure === "boolean" ? { secure: c.secure } : {}),
      ...(typeof c.httpOnly === "boolean" ? { httpOnly: c.httpOnly } : {}),
      ...(SAME_SITE.has(c.sameSite) ? { sameSite: c.sameSite } : {}),
      ...(typeof c.expirationDate === "number" ? { expirationDate: c.expirationDate } : {}),
    });
  }
  return out;
}

/**
 * Seal a site's cookies to a Deti key. Returns { text, expiresAt, cookieCount }. Throws SealError: "badKey", "badSite",
 * "noCookies" (none left after packing) or "tooLarge" (past what Deti accepts).
 */
export async function sealSession({ detiKey, site, cookies, browser, profile, now = Date.now() }) {
  if (!SITE.test(String(site))) throw new SealError("badSite");
  const { key } = await parseDetiKey(detiKey);
  const detiPub = fromBase64Url(key.slice(KEY_PREFIX.length));
  const packed = packCookies(cookies, now);
  if (!packed.length) throw new SealError("noCookies");
  const s = subtle();
  const id = toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  const json = { v: 1, site, iat: now, exp: now + SESSION_TTL_MS, id, cookies: packed, browser: browser ? String(browser).slice(0, 120) : undefined, profile: profile ? String(profile).slice(0, 100) : undefined };
  const plain = await deflateRaw(new TextEncoder().encode(JSON.stringify(json)));

  const eph = await s.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const ephPub = new Uint8Array(await s.exportKey("raw", eph.publicKey));
  const peer = await s.importKey("raw", detiPub, { name: "X25519" }, false, []);
  const shared = new Uint8Array(await s.deriveBits({ name: "X25519", public: peer }, eph.privateKey, 256));
  if (shared.every((b) => b === 0)) throw new SealError("badKey");
  const ikm = await s.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const aes = await s.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: concat(ephPub, detiPub), info: new TextEncoder().encode(SESSION_INFO) },
    ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt"],
  );
  const keyId = new Uint8Array(await s.digest("SHA-256", detiPub)).subarray(0, 8);
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const prefix = `${SESSION_PREFIX}${site}.`;
  const aad = concat(new TextEncoder().encode(prefix), keyId, ephPub);
  const ct = new Uint8Array(await s.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 }, aes, plain));
  const text = prefix + toBase64Url(concat(keyId, ephPub, nonce, ct));
  if (text.length > MAX_SESSION_CHARS) throw new SealError("tooLarge");
  return { text, expiresAt: json.exp, cookieCount: packed.length };
}
