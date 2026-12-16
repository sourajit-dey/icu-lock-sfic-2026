import "dotenv/config";

import { api, loginAdmin, loginHospital, requireSeed } from "./_lib.js";

/**
 * `npm run sim:race` (AGENT.md §17.2): four ambulances ask for the last bed
 * at HOSP-C at the same instant. Exactly one locks; the rest are rerouted.
 * Prints locked and rerouted counts. The server must be running (`npm start`
 * after `npm run reset`) - the race goes through the real API like a phone.
 */

const seed = requireSeed();
const hospitalId = "HOSP-C";
const racers = [
  { reg: "WB-02", lat: 22.552, lng: 88.295 },
  { reg: "WB-03", lat: 22.535, lng: 88.435 },
  { reg: "WB-04", lat: 22.485, lng: 88.362 },
  { reg: "WB-05", lat: 22.575, lng: 88.41 },
];

const tokenFor = (reg) => {
  const vehicle = seed.vehicles?.find((v) => v.reg === reg);
  if (!vehicle) throw new Error(`${reg} is not in data/seed.local.json - run npm run reset`);
  return vehicle.token;
};

// Simultaneous creates, then near-simultaneous accepts at the last-bed hospital.
const created = await Promise.all(
  racers.map(async (racer) => {
    const outcome = await api("POST", "/api/requests", {
      token: tokenFor(racer.reg),
      body: {
        bedClass: "L3_VENT",
        gps: { lat: racer.lat, lng: racer.lng },
        idempotencyKey: `sim-race-${racer.reg}-${Date.now()}`,
      },
    });
    return { reg: racer.reg, request: outcome.request };
  }),
);

const hospitalToken = await loginHospital(seed, hospitalId);
await Promise.all(
  created.map(({ request }) =>
    api("POST", `/api/hospital/offers/${request.id}/accept`, {
      token: hospitalToken,
      body: {},
    }).catch(() => null),
  ),
);

await new Promise((resolve) => setTimeout(resolve, 800));

const adminToken = await loginAdmin(seed);
const overview = await api("GET", "/api/admin/overview", { token: adminToken });
const mine = (overview.ambulances ?? []).filter((a) => racers.some((r) => r.reg === a.vehicleReg));
const locked = mine.filter((a) => a.state === "LOCKED" && a.acceptedHospitalId === hospitalId);
const rerouted = mine.length - locked.length;

console.log(`sim:race - ${mine.length} ambulances raced for the last ${hospitalId} L3_VENT bed`);
for (const ambulance of mine) {
  console.log(
    `  ${ambulance.vehicleReg}: ${ambulance.state} @ ${ambulance.acceptedHospitalId ?? "-"} eta ${ambulance.etaMin ?? "?"} min`,
  );
}
console.log(`locked: ${locked.length}`);
console.log(`rerouted: ${rerouted}`);
if (locked.length !== 1) {
  console.error("Expected exactly 1 locked ambulance. Is the server freshly reset?");
  process.exit(1);
}
