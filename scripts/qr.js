import "dotenv/config";

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import QRCode from "qrcode";

import { loadSeedLocal, repoRoot } from "./_lib.js";

/**
 * Deferred QR generator (`npm run qr`, Step 3).
 *
 * Reads PUBLIC_BASE_URL from the environment. When unset or still pointing at
 * localhost, prints "Set PUBLIC_BASE_URL after hosting" and exits cleanly so the
 * offline/manual-entry prototype never emits unusable localhost QR sheets.
 * Once PUBLIC_BASE_URL is set to the hosted HTTPS address, encodes
 * `${PUBLIC_BASE_URL}/a/${token}` (plus `?replay=R1` for WB-01 when SIMULATOR=true).
 */

const rawBase = (process.env.PUBLIC_BASE_URL ?? "").trim();

function isHostedUrl(value) {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return host !== "localhost" && host !== "127.0.0.1" && host !== "0.0.0.0";
  } catch {
    return false;
  }
}

if (!isHostedUrl(rawBase)) {
  console.log("Set PUBLIC_BASE_URL after hosting");
  process.exit(0);
}

const seed = loadSeedLocal();
if (!seed?.vehicles?.length) {
  console.error("No data/seed.local.json yet. Run `npm run reset` first.");
  process.exit(1);
}

const { config } = await import("../server/src/config.js");
const base = rawBase.replace(/\/$/, "");
const outDir = path.join(repoRoot, "out");
const qrDir = path.join(outDir, "qr");
mkdirSync(qrDir, { recursive: true });

const items = seed.vehicles.map((vehicle) => {
  const replay = config.SIMULATOR && vehicle.reg === config.BACKGROUND_HERO_REG
    ? `?replay=${config.BACKGROUND_HERO_REPLAY_ROUTE}`
    : "";
  const url = `${base}/a/${vehicle.token}${replay}`;
  return { reg: vehicle.reg, token: vehicle.token, url };
});

for (const item of items) {
  await QRCode.toFile(path.join(qrDir, `${item.reg}.png`), item.url, {
    width: 512,
    margin: 2,
  });
}

const cards = items
  .map(
    (item) => `
    <figure class="card">
      <img src="qr/${item.reg}.png" alt="QR for ${item.reg}" />
      <figcaption><strong>${item.reg}</strong><br/><span>${item.url}</span></figcaption>
    </figure>`,
  )
  .join("\n");

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>ICU Lock ambulance QR sheet</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; }
  .card { border: 1px solid #999; border-radius: 12px; padding: 16px; text-align: center; break-inside: avoid; }
  .card img { width: 200px; height: 200px; }
  figcaption { overflow-wrap: anywhere; font-size: 12px; }
</style></head><body>
<h1>ICU Lock ambulance QR stickers</h1>
<p>Base URL: ${base}</p>
<div class="grid">${cards}
</div></body></html>
`;

writeFileSync(path.join(outDir, "qr-sheet.html"), html, "utf8");
console.log(`Generated ${items.length} QR sticker(s) for ${base} -> out/qr/ & out/qr-sheet.html`);
