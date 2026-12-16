import "dotenv/config";

import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import QRCode from "qrcode";

import { repoRoot, SEED_LOCAL_PATH } from "./_lib.js";
import { generatePin } from "../server/src/services/credentials.js";
import {
  hospitalsFromSeedConfig,
  hospitalsFromWorld,
  loadSeedConfig,
  loadStory,
  loadWorld,
} from "../server/src/sim/seed.js";

/**
 * `npm run reset` (AGENT.md §17.1). Run before every presentation:
 *   1. picks the world (§17.2 story mode from scenarios/world.json when
 *      SIMULATOR=true, otherwise relative placement from data/seed.config.json
 *      around SEED_CENTER);
 *   2. marks every count just verified by the nodal officer;
 *   3. generates random PINs and ambulance tokens into
 *      out/credentials.local.txt (gitignored) - never into any UI;
 *   4. writes out/qr/<REG>.png plus a printable qr-sheet.html;
 *   5. archives the old anchors.log and starts a fresh audit chain;
 *   6. writes data/seed.local.json, which the next `npm start` loads.
 *
 * The server keeps its world in memory, so reset takes effect on next start
 * (stop the old process first).
 */

const { config } = await import("../server/src/config.js");
const { createTokens } = await import("../server/src/services/tokens.js");

const now = Date.now();
const storyMode = config.SIMULATOR;

let hospitals;
let vehicleRegs;
if (storyMode) {
  hospitals = hospitalsFromWorld(loadWorld(), now);
  const story = loadStory();
  vehicleRegs = (story.cast ?? []).map((member) => member.reg);
} else {
  hospitals = hospitalsFromSeedConfig(loadSeedConfig(), { center: config.SEED_CENTER, now });
  vehicleRegs = Array.from({ length: config.AMBULANCE_COUNT }, (_, i) =>
    `WB-${String(i + 1).padStart(2, "0")}`,
  );
}

const hospitalPins = Object.fromEntries(
  hospitals.map((hospital) => [hospital.id, generatePin()]),
);
const adminPin = generatePin();
const tokens = createTokens({ config, clock: Date.now });

const publicBase = config.PUBLIC_BASE_URL.replace(/\/$/, "");
const vehicles = vehicleRegs.map((reg) => {
  const token = tokens.issueAmbulanceToken(reg);
  const url = storyMode && reg === "WB-01"
    ? `${publicBase}/a/${token}?replay=R1`
    : `${publicBase}/a/${token}`;
  return { reg, token, url };
});

// Seed file the server loads on boot. verifiedAgoMin preserves initial freshness
// (including any deliberately aging/stale demo pool) relative to boot time (§17.1).
const seedHospitals = hospitals.map((hospital) => ({
  ...hospital,
  pools: Object.fromEntries(
    Object.entries(hospital.pools).map(([bedClass, pool]) => [
      bedClass,
      {
        ...pool,
        verifiedAt: 0,
        verifiedAgoMin: Math.max(0, Math.round((now - (pool.verifiedAt ?? now)) / 60_000)),
      },
    ]),
  ),
}));

mkdirSync(path.dirname(SEED_LOCAL_PATH), { recursive: true });
writeFileSync(
  SEED_LOCAL_PATH,
  JSON.stringify(
    {
      mode: storyMode ? "story" : "seed",
      createdAt: new Date(now).toISOString(),
      hospitals: seedHospitals,
      hospitalPins,
      adminPin,
      vehicles,
    },
    null,
    2,
  ),
  "utf8",
);

// Anchors: archive the old chain head, start a new chain (§17.1 step 6).
const anchorsPath = path.join(repoRoot, "data", "anchors.log");
if (existsSync(anchorsPath)) {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  renameSync(anchorsPath, path.join(repoRoot, "data", `anchors.archive-${stamp}.log`));
}
writeFileSync(anchorsPath, "", "utf8");

// Credentials card + QR sheet (out/ is gitignored).
const outDir = path.join(repoRoot, "out");
const qrDir = path.join(outDir, "qr");
mkdirSync(qrDir, { recursive: true });

const credentialLines = [
  "ICU Lock - local credentials (never render these in a UI)",
  `Generated ${new Date(now).toISOString()} mode=${storyMode ? "story (SIMULATOR=true)" : "seed"}`,
  "",
  `Admin PIN (Swasthya Bhawan): ${adminPin}`,
  "",
  ...hospitals.map(
    (hospital) => `${hospital.id} (${hospital.name}) PIN: ${hospitalPins[hospital.id]}`,
  ),
  "",
  "Ambulances:",
  ...vehicles.map((vehicle) => `  ${vehicle.reg} | token: ${vehicle.token} | ${vehicle.url}`),
  "",
];
writeFileSync(path.join(outDir, "credentials.local.txt"), credentialLines.join("\n"), "utf8");

for (const vehicle of vehicles) {
  const pngPath = path.join(qrDir, `${vehicle.reg}.png`);
  await QRCode.toFile(pngPath, vehicle.url, { width: 512, margin: 2 });
}

const sheetCards = vehicles
  .map(
    (vehicle) => `
    <figure class="card">
      <img src="qr/${vehicle.reg}.png" alt="QR for ${vehicle.reg}" />
      <figcaption><strong>${vehicle.reg}</strong><br/><span>${vehicle.url}</span></figcaption>
    </figure>`,
  )
  .join("\n");
const sheet = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>ICU Lock ambulance QR sheet</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; }
  .card { border: 1px solid #999; border-radius: 12px; padding: 16px; text-align: center; break-inside: avoid; }
  .card img { width: 200px; height: 200px; }
  figcaption { overflow-wrap: anywhere; font-size: 12px; }
</style></head><body>
<h1>ICU Lock ambulance QR stickers</h1>
<p>Print, cut, and stick one per ambulance. Simulated vehicles are marked.</p>
<div class="grid">${sheetCards}
</div></body></html>
`;
writeFileSync(path.join(outDir, "qr-sheet.html"), sheet, "utf8");

console.log(`icu-lock reset (${storyMode ? "story mode" : "seed mode"})`);
console.log(`  hospitals  ${hospitals.length}`);
console.log(`  ambulances ${vehicles.length} (${vehicleRegs.join(", ")})`);
console.log(`  qr sheet   out/qr-sheet.html`);
console.log(`  credentials out/credentials.local.txt`);
console.log(`  admin PIN  ${adminPin}`);
for (const hospital of hospitals) {
  console.log(`  ${hospital.id} PIN ${hospitalPins[hospital.id]}`);
}
console.log("Next: npm start (reset takes effect on the next start).");
