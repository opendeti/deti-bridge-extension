// «Copy session»: what the Bridge seals opens with the Deti key's private half exactly as Deti opens it (a reference opener in
// node:crypto, the same steps as deti-agent src/media-library/session-seal.ts), only for its site, and never shows a cookie in the
// clear. All cookies here are fake.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { test } from "node:test";
import { KEY_PREFIX, MAX_SESSION_CHARS, packCookies, parseDetiKey, SealError, sealSession, SESSION_PREFIX, SESSION_TTL_MS } from "../session-seal.js";
import { cookiesForSite, siteForHost, SITES } from "../sites.js";

/** A Deti key pair as Deti makes it: the text the admin page shows, and the private key that stays on Deti. */
function detiKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("x25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  return { text: KEY_PREFIX + raw.toString("base64url"), raw, privateKey };
}

/** Deti's side, step for step: the site in the clear, the key id, X25519 + HKDF-SHA256, AES-256-GCM with the AAD, inflate. */
function openAsDeti(pair, text) {
  const site = text.slice(SESSION_PREFIX.length).split(".", 1)[0];
  const prefix = `${SESSION_PREFIX}${site}.`;
  const bin = Buffer.from(text.slice(prefix.length), "base64url");
  const keyId = bin.subarray(0, 8), ephPub = bin.subarray(8, 40), nonce = bin.subarray(40, 52), tag = bin.subarray(bin.length - 16), ct = bin.subarray(52, bin.length - 16);
  assert.deepEqual(keyId, crypto.createHash("sha256").update(pair.raw).digest().subarray(0, 8), "sealed for this Deti");
  const peer = crypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x: ephPub.toString("base64url") }, format: "jwk" });
  const shared = crypto.diffieHellman({ privateKey: pair.privateKey, publicKey: peer });
  const key = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([ephPub, pair.raw]), "deti-session-v1", 32));
  const d = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  d.setAAD(Buffer.concat([Buffer.from(prefix), keyId, ephPub]));
  d.setAuthTag(tag);
  return { site, json: JSON.parse(zlib.inflateRawSync(Buffer.concat([d.update(ct), d.final()])).toString("utf8")) };
}

const FAKE = [
  { name: "SID", value: "fake-sid", domain: ".google.com", path: "/", secure: true, httpOnly: true, sameSite: "no_restriction", expirationDate: 4_000_000_000, storeId: "0", session: false },
  { name: "old", value: "fake-old", domain: ".google.com", path: "/", expirationDate: 1 },
  { name: "flow", value: "fake-flow", domain: "labs.google", path: "/", hostOnly: true, sameSite: "weird" },
];

test("a Deti key is read and fingerprinted like Deti does; anything else is refused", async () => {
  const pair = detiKeyPair();
  const k = await parseDetiKey(`  ${pair.text}\n`);
  assert.equal(k.key, pair.text);
  assert.equal(k.fingerprint, crypto.createHash("sha256").update(pair.raw).digest().subarray(0, 8).toString("base64url"));
  for (const bad of ["", "deti-key.v1.short", pair.text.replace(KEY_PREFIX, "deti-key.v2."), "deti-session.v1.google-flow.AAAA"]) {
    await assert.rejects(parseDetiKey(bad), (e) => e instanceof SealError && e.reason === "badKey", bad);
  }
});

test("sealed with the extension's code, opened as Deti: site, times, a one-use id, packed cookies; nothing readable in the text", async () => {
  const pair = detiKeyPair();
  const now = 1_800_000_000_000;
  const out = await sealSession({ detiKey: pair.text, site: "google-flow", cookies: FAKE, browser: "Mozilla/5.0 test", profile: "Work", now });
  assert.ok(out.text.startsWith(`${SESSION_PREFIX}google-flow.`));
  assert.match(out.text, /^[a-z0-9.-]+\.[A-Za-z0-9_-]+$/, "base64url, pasteable");
  assert.ok(!out.text.includes("fake-sid"));
  assert.equal(out.expiresAt, now + SESSION_TTL_MS);
  assert.equal(out.cookieCount, 2, "the expired cookie is left out");
  const { site, json } = openAsDeti(pair, out.text);
  assert.equal(site, "google-flow");
  assert.equal(json.v, 1);
  assert.equal(json.site, "google-flow");
  assert.equal(json.iat, now);
  assert.equal(json.exp, now + SESSION_TTL_MS);
  assert.match(json.id, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(json.profile, "Work");
  assert.deepEqual(json.cookies.map((c) => c.name), ["SID", "flow"]);
  assert.equal("storeId" in json.cookies[0], false);
  assert.equal("sameSite" in json.cookies[1], false, "an unknown sameSite is dropped");
  const again = await sealSession({ detiKey: pair.text, site: "google-flow", cookies: FAKE, now });
  assert.notEqual(openAsDeti(pair, again.text).json.id, json.id, "every copy has its own id");
});

test("changing the site in the clear, or any byte, breaks the seal", async () => {
  const pair = detiKeyPair();
  const out = await sealSession({ detiKey: pair.text, site: "google-flow", cookies: FAKE });
  assert.throws(() => openAsDeti(pair, out.text.replace(".google-flow.", ".muse-ai.")));
  const bin = Buffer.from(out.text.slice(`${SESSION_PREFIX}google-flow.`.length), "base64url");
  bin[60] ^= 1;
  assert.throws(() => openAsDeti(pair, `${SESSION_PREFIX}google-flow.${bin.toString("base64url")}`));
  assert.throws(() => openAsDeti(detiKeyPair(), out.text), "another Deti cannot open it");
});

test("refusals: no cookies left, a bad site id, a session past Deti's size limit", async () => {
  const pair = detiKeyPair();
  await assert.rejects(sealSession({ detiKey: pair.text, site: "google-flow", cookies: [FAKE[1]] }), (e) => e.reason === "noCookies");
  await assert.rejects(sealSession({ detiKey: pair.text, site: "Google Flow", cookies: FAKE }), (e) => e.reason === "badSite");
  const huge = Array.from({ length: 1500 }, (_, i) => ({ name: `fake_${i}`, value: crypto.randomBytes(80).toString("hex"), domain: ".google.com", path: "/" }));
  await assert.rejects(sealSession({ detiKey: pair.text, site: "google-flow", cookies: huge }), (e) => e.reason === "tooLarge");
  const fits = await sealSession({ detiKey: pair.text, site: "google-flow", cookies: huge.slice(0, 100) });
  assert.ok(fits.text.length < MAX_SESSION_CHARS);
});

test("sites: a tab's host names its site; only that site's cookies are sealed", () => {
  assert.equal(siteForHost("labs.google")?.id, "google-flow");
  assert.equal(siteForHost("www.meta.ai")?.id, "muse-ai");
  assert.equal(siteForHost("example.com"), null);
  const flow = SITES.find((s) => s.id === "google-flow");
  const mixed = [...FAKE, { name: "c_user", value: "fake", domain: ".facebook.com" }, { name: "x", value: "fake", domain: ".notgoogle.com" }];
  assert.deepEqual(cookiesForSite(flow, mixed).map((c) => c.name), ["SID", "old", "flow"]);
  assert.deepEqual(packCookies(mixed, Date.now()).map((c) => c.name), ["SID", "flow", "c_user", "x"], "packing alone keeps the domain filter to the caller");
});
