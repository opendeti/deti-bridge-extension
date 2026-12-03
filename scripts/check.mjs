// The extension's build check (it ships as plain files, so this is the build): the manifest is valid MV3 and names files that
// exist; every script parses; both locales hold the same messages with the same placeholders; every message the page or the
// script asks for exists; the store's description limit holds. Exit 1 on any problem.
//   node scripts/check.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const json = (f) => { try { return JSON.parse(read(f)); } catch (e) { problems.push(`${f}: ${e.message}`); return {}; } };

const manifest = json("manifest.json");
if (manifest.manifest_version !== 3) problems.push("manifest: manifest_version must be 3");
if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version))) problems.push("manifest: version must be x.y.z");
for (const f of [manifest.action?.default_popup].filter(Boolean)) if (!fs.existsSync(path.join(ROOT, f))) problems.push(`manifest: ${f} is missing`);

const locales = fs.readdirSync(path.join(ROOT, "_locales"));
if (!locales.includes(manifest.default_locale)) problems.push(`manifest: default_locale ${manifest.default_locale} has no _locales folder`);
const messages = Object.fromEntries(locales.map((l) => [l, json(`_locales/${l}/messages.json`)]));
const base = messages[manifest.default_locale] ?? {};
const placeholdersOf = (m) => [...String(m?.message ?? "").matchAll(/\$([A-Za-z0-9_@]+)\$/g)].map((x) => x[1].toLowerCase()).sort().join(",");
for (const [lang, set] of Object.entries(messages)) {
  for (const k of Object.keys(base)) {
    if (!set[k]) { problems.push(`_locales/${lang}: ${k} is missing`); continue; }
    if (placeholdersOf(set[k]) !== placeholdersOf(base[k])) problems.push(`_locales/${lang}: ${k} uses other placeholders than ${manifest.default_locale}`);
    for (const p of placeholdersOf(set[k]).split(",").filter(Boolean)) if (!set[k].placeholders?.[p]) problems.push(`_locales/${lang}: ${k} has no placeholder ${p}`);
  }
  for (const k of Object.keys(set)) if (!base[k]) problems.push(`_locales/${lang}: ${k} is not in ${manifest.default_locale}`);
  const desc = set.extDescription?.message ?? "";
  if (desc.length > 132) problems.push(`_locales/${lang}: extDescription is ${desc.length} characters (132 at most)`);
}

const scripts = fs.readdirSync(ROOT).filter((f) => f.endsWith(".js"));
for (const f of scripts) {
  try { execFileSync(process.execPath, ["--check", path.join(ROOT, f)], { stdio: "pipe" }); }
  catch (e) { problems.push(`${f}: ${String(e.stderr || e.message).split("\n").slice(0, 4).join(" ")}`); }
}
const asked = new Set();
for (const f of ["popup.html"]) for (const m of read(f).matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g)) asked.add(m[1]);
for (const f of scripts) for (const m of read(f).matchAll(/\bmsg\("([A-Za-z0-9_]+)"/g)) asked.add(m[1]);
for (const f of scripts) for (const m of read(f).matchAll(/:\s*"(error[A-Za-z]+)"/g)) asked.add(m[1]);
for (const m of JSON.stringify(manifest).matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) asked.add(m[1]);
for (const k of asked) if (!base[k]) problems.push(`message ${k} is used but not in _locales/${manifest.default_locale}`);

if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`);
  process.exit(1);
}
console.log(`OK: manifest ${manifest.version}, ${scripts.length} scripts, ${locales.length} locales × ${Object.keys(base).length} messages`);
