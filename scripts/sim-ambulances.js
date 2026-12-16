import "dotenv/config";

import { api, loadSeedLocal, loadConfig } from "./_lib.js";
import { loadAllRoutes, pointAtDistance, routeLengthKm } from "../server/src/sim/seed.js";

/**
 * `npm run sim:ambulances` (AGENT.md §4): fake moving ambulances for the
 * admin map, labelled Simulated in every view that shows them. Each vehicle
 * creates a real request through the API and pings along its road route;
 * ping timestamps run on the world clock (real time x SCENARIO_SPEED) so the
 * jump guard and ETA smoothing see a plausible 40 km/h ambulance.
 *
 * Usage: node scripts/sim-ambulances.js [WB-06 WB-07]
 * With no arguments it drives the two background cast members. Runs until
 * Ctrl-C. The server must be running with simulator seed data.
 */

const seed = loadSeedLocal();
if (!seed) {
  console.error("No data/seed.local.json yet. Run `npm run reset` first.");
  process.exit(1);
}
const config = await loadConfig();
const routes = loadAllRoutes();
const speed = config.SIMULATOR ? config.SCENARIO_SPEED : 1;

const requested = process.argv.slice(2);
const cast = [
  { reg: "WB-06", routeId: "R6", bedClass: "L3_VENT", hospitalId: "HOSP-A" },
  { reg: "WB-07", routeId: "R7", bedClass: "L3_VENT", hospitalId: "HOSP-D" },
  { reg: "WB-05", routeId: "R5", bedClass: "L2_ICU", hospitalId: "HOSP-A" },
];
const drivers = (requested.length
  ? cast.filter((member) => requested.includes(member.reg))
  : cast.slice(0, 2));
if (!drivers.length) {
  console.error(`None of ${requested.join(", ")} are drivable cast members (${cast.map((c) => c.reg).join(", ")})`);
  process.exit(1);
}

const tokenFor = (reg) => {
  const vehicle = seed.vehicles?.find((v) => v.reg === reg);
  if (!vehicle) throw new Error(`${reg} is not in data/seed.local.json - run npm run reset`);
  return vehicle.token;
};

const worldStartReal = Date.now();
const worldNow = () => worldStartReal + (Date.now() - worldStartReal) * speed;
const speedKmh = 40;

for (const driver of drivers) {
  const points = routes[driver.routeId]?.points;
  if (!points) {
    console.error(`No route ${driver.routeId} in data/routes/`);
    process.exit(1);
  }
  driver.points = points;
  driver.totalKm = routeLengthKm(points);
  driver.distKm = 0;
  const created = await api("POST", "/api/requests", {
    token: tokenFor(driver.reg),
    body: {
      bedClass: driver.bedClass,
      gps: pointAtDistance(points, 0),
      idempotencyKey: `sim-ambulances-${driver.reg}-${Date.now()}`,
    },
  }).catch((error) => {
    console.error(`${driver.reg}: create failed (${error.message}). Already an active request?`);
    return null;
  });
  if (!created) continue;
  driver.requestId = created.request.id;
  const hospitalPin = seed.hospitalPins?.[driver.hospitalId];
  if (hospitalPin) {
    const session = await api("POST", "/api/hospital/login", {
      body: { hospitalId: driver.hospitalId, pin: hospitalPin },
    }).catch(() => null);
    if (session) {
      await api("POST", `/api/hospital/offers/${driver.requestId}/accept`, {
        token: session.token,
        body: {},
      }).catch(() => null);
    }
  }
  console.log(`${driver.reg} Simulated - driving ${driver.routeId} to ${driver.hospitalId}`);
}

console.log(`Pinging every ${config.PING_SEC}s at ${speed}x world speed. Ctrl-C to stop.`);
let lastTick = Date.now();
const timer = setInterval(async () => {
  const nowReal = Date.now();
  const worldDtKm = (speedKmh * (nowReal - lastTick) * speed) / 3_600_000;
  lastTick = nowReal;
  for (const driver of drivers) {
    if (!driver.requestId || driver.distKm >= driver.totalKm) continue;
    driver.distKm = Math.min(driver.totalKm, driver.distKm + worldDtKm);
    const position = pointAtDistance(driver.points, driver.distKm);
    await api("POST", `/api/requests/${driver.requestId}/ping`, {
      token: tokenFor(driver.reg),
      body: { lat: position.lat, lng: position.lng, ts: Math.round(worldNow()) },
    }).catch(() => null);
  }
}, Math.max(1, config.PING_SEC) * 1000);

process.on("SIGINT", () => {
  clearInterval(timer);
  console.log("Stopped.");
  process.exit(0);
});
