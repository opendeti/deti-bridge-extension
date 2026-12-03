// «Connect» on the same machine: Deti Bridge finds Deti's admin server on 127.0.0.1, reads its public session key without any
// pairing, keeps the first key it sees and never uses a different one silently. All keys here are throwaway.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { DEFAULT_DETI_BASE, findLocalDeti, normalizeDetiBase, SESSION_KEY_PATH } from "../local-deti.js";
import { KEY_PREFIX } from "../session-seal.js";

const detiKey = () => KEY_PREFIX + Buffer.from(crypto.generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x, "base64url").toString("base64url");

test("a Deti address is this machine only, normalised to http://127.0.0.1:<port>", () => {
  assert.equal(normalizeDetiBase("http://127.0.0.1:7979"), "http://127.0.0.1:7979");
  assert.equal(normalizeDetiBase(" localhost:8080/ "), "http://127.0.0.1:8080");
  assert.equal(normalizeDetiBase("http://LOCALHOST:1"), "http://127.0.0.1:1");
  for (const bad of ["https://127.0.0.1:7979", "http://192.168.1.2:7979", "http://deti.example:7979", "http://127.0.0.1", "http://127.0.0.1:0", "http://127.0.0.1:70000", "", null]) {
    assert.equal(normalizeDetiBase(bad), null, String(bad));
  }
});

test("Deti on this machine is found at the saved address, else the default one; its key needs no pairing", async () => {
  const key = detiKey();
  const asked = [];
  const answers = { [`http://127.0.0.1:8080${SESSION_KEY_PATH}`]: { key, fingerprint: "x", ttlMs: 600_000 } };
  const fetchJson = async (url) => { asked.push(url); if (!answers[url]) throw new Error("refused"); return answers[url]; };

  const saved = await findLocalDeti({ saved: { base: "http://127.0.0.1:8080" }, fetchJson });
  assert.equal(saved?.base, "http://127.0.0.1:8080");
  assert.equal(saved?.key, key);
  assert.match(saved?.fingerprint ?? "", /^[A-Za-z0-9_-]{11}$/);
  assert.equal(saved?.changed, false, "nothing trusted before: first use");
  assert.deepEqual(asked, [`http://127.0.0.1:8080${SESSION_KEY_PATH}`]);

  answers[`${DEFAULT_DETI_BASE}${SESSION_KEY_PATH}`] = { key };
  delete answers[`http://127.0.0.1:8080${SESSION_KEY_PATH}`];
  const fallback = await findLocalDeti({ saved: { base: "http://127.0.0.1:8080", key }, fetchJson });
  assert.equal(fallback?.base, DEFAULT_DETI_BASE, "the saved address does not answer: the default one");
  assert.equal(fallback?.changed, false);

  assert.equal(await findLocalDeti({ saved: null, fetchJson: async () => { throw new Error("nothing listens"); } }), null);
  assert.equal(await findLocalDeti({ saved: null, fetchJson: async () => ({ key: "not a key" }) }), null, "something that is not Deti");
});

test("a different key on the same port is reported, never used silently", async () => {
  const before = detiKey(), now = detiKey();
  const found = await findLocalDeti({ saved: { base: DEFAULT_DETI_BASE, key: before }, fetchJson: async () => ({ key: now }) });
  assert.equal(found?.key, now);
  assert.equal(found?.changed, true);
});
