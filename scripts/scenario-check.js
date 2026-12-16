import "dotenv/config";

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

/**
 * `npm run scenario:check` (AGENT.md §17.2 self-check): runs the whole story
 * headless with autopilot on every human step and asserts every `expect` -
 * hero PRE_ACCEPTED then LOCKED only after 2 in-window pings; the race gives
 * exactly 1 locked; the silent branch prompts then auto-releases; ER Full
 * leaves one bed held and the old pass fails; the second gate scan is
 * rejected; the chain verifies. Fixed data, controllable clock, no
 * randomness. The story runs TWICE in a row; both runs must pass.
 *
 * Everything goes through the real HTTP API on an ephemeral port, exactly
 * like the stage player - only the clock is fake.
 */

process.env.NODE_ENV = "test";
process.env.SIMULATOR = "true";
process.env.SCENARIO_SPEED = "40";
process.env.ACK_SLA_SEC = "90";
process.env.OCR_MODE = "cached";
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  process.env.JWT_SECRET = randomBytes(48).toString("base64url");
}
if (!process.env.HMAC_SECRET || process.env.HMAC_SECRET.length < 32) {
  process.env.HMAC_SECRET = randomBytes(48).toString("base64url");
}

const { config } = await import("../server/src/config.js");
const { createApp } = await import("../server/src/app.js");
const { createMemoryStore } = await import("../server/src/store/memoryStore.js");
const { createCredentials } = await import("../server/src/services/credentials.js");
const { createTokens } = await import("../server/src/services/tokens.js");
const { createWatchdog } = await import("../server/src/services/watchdog.js");
const {
  hospitalsFromWorld,
  loadAllRoutes,
  loadStory,
  loadWorld,
  pointAtDistance,
  routeLengthKm,
  haversineKm,
} = await import("../server/src/sim/seed.js");

const story = loadStory();
const world = loadWorld();
const routes = loadAllRoutes();
const MIN = 60_000;

function assert(condition, message, failures) {
  if (condition) {
    console.log(`  ok    ${message}`);
  } else {
    failures.push(message);
    console.log(`  FAIL  ${message}`);
  }
}

async function runStory(runLabel) {
  const failures = [];
  let now = Date.UTC(2026, 0, 1, 9, 0, 0);
  const clock = () => now;
  const advanceMin = (minutes) => {
    now += minutes * MIN;
  };

  const hospitals = hospitalsFromWorld(world, now);
  const hospitalById = Object.fromEntries(hospitals.map((h) => [h.id, h]));
  const credentials = createCredentials({
    hospitalPins: Object.fromEntries(hospitals.map((h) => [h.id, "246810"])),
    adminPin: "135790",
    vehicles: (story.cast ?? []).map((m) => m.reg),
  });
  const tokens = createTokens({ config, clock });
  const store = createMemoryStore({ hospitals, clock });
  const watchdog = createWatchdog({ store, config, clock });
  const app = createApp({ store, credentials, tokens, config, clock });

  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const ambToken = (reg) => tokens.issueAmbulanceToken(reg);
  const hospToken = (id) => tokens.issueHospitalToken(id);
  const adminToken = tokens.issueAdminToken();

  async function api(method, routePath, token, body) {
    const response = await fetch(`${baseUrl}${routePath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const parsed = await response.json().catch(() => null);
    return { status: response.status, body: parsed };
  }

  const ambState = async (reg) => (await api("GET", "/api/state", ambToken(reg))).body?.request ?? null;
  const overview = async () => (await api("GET", "/api/admin/overview", adminToken)).body;
  const poolOf = (data, hospitalId, bedClass) =>
    data.hospitals.find((h) => h.id === hospitalId)?.pools?.[bedClass];

  async function create(reg, bedClass, gps) {
    const outcome = await api("POST", "/api/requests", ambToken(reg), {
      bedClass,
      gps,
      idempotencyKey: `check-${runLabel}-${reg}-${now}`,
    });
    return outcome;
  }

  async function ping(reg, requestId, position) {
    return api("POST", `/api/requests/${requestId}/ping`, ambToken(reg), {
      lat: position.lat,
      lng: position.lng,
      ts: now,
    });
  }

  async function acceptAt(reg, hospitalId) {
    const state = await ambState(reg);
    if (!state) return { status: 409, body: { error: "NO_ACTIVE_REQUEST" } };
    return api("POST", `/api/hospital/offers/${state.id}/accept`, hospToken(hospitalId), {});
  }

  try {
    console.log(`\n[${runLabel}] background ambulances`);
    for (const reg of ["WB-06", "WB-07"]) {
      const member = story.cast.find((m) => m.reg === reg);
      const points = routes[member.routeId].points;
      const created = await create(reg, member.bedClass, pointAtDistance(points, 0));
      assert(created.status < 300, `${reg} created`, failures);
      await acceptAt(reg, member.destinationHospitalId);
      const state = await ambState(reg);
      assert(
        state?.state === "LOCKED",
        `${reg} LOCKED at ${member.destinationHospitalId} (got ${state?.state})`,
        failures,
      );
      advanceMin(1);
      await ping(reg, state.id, pointAtDistance(points, 0.7));
    }

    console.log(`[${runLabel}] hero request`);
    const r1 = routes.R1.points;
    const heroStart = pointAtDistance(r1, 0);
    const heroCreated = await create("WB-01", "L3_VENT", heroStart);
    assert(heroCreated.status < 300, "WB-01 created", failures);
    const heroId = heroCreated.body.request.id;
    let hero = await ambState("WB-01");
    assert(hero?.state === "OFFERED", `WB-01 OFFERED (got ${hero?.state})`, failures);
    assert(
      (hero?.offers ?? []).some((o) => o.hospitalId === "HOSP-B"),
      "HOSP-B is in the hero fan-out",
      failures,
    );

    const accepted = await acceptAt("WB-01", "HOSP-B");
    assert(accepted.status < 300, "HOSP-B accepts WB-01", failures);
    hero = await ambState("WB-01");
    assert(
      hero?.state === "PRE_ACCEPTED",
      `WB-01 PRE_ACCEPTED (75 min out, got ${hero?.state})`,
      failures,
    );
    let data = await overview();
    assert(
      poolOf(data, "HOSP-B", "L3_VENT")?.vacant === 2,
      "HOSP-B L3_VENT vacant still 2 while PRE_ACCEPTED",
      failures,
    );

    console.log(`[${runLabel}] hero approach + lock hysteresis`);
    const targetB = hospitalById["HOSP-B"].coordinates;
    void targetB;
    // Drive the route in 2 km steps (world time matched to 40 km/h) and
    // observe ETA/state after every ping. This is geometry-agnostic: road
    // polylines curve, so ETA comes from the server, never from assumed
    // distances. Lock hysteresis is asserted from the observed sequence:
    // the first ping with ETA inside the window must NOT lock, and LOCKED
    // may only appear on a ping whose predecessor was also inside.
    const etaSequence = [];
    hero = await ambState("WB-01");
    assert(hero?.state === "PRE_ACCEPTED", `WB-01 PRE_ACCEPTED before approach (got ${hero?.state})`, failures);
    let dist = 0;
    const totalKm = routeLengthKm(r1);
    let firstInWindowState = null;
    while (dist < totalKm && hero?.state !== "LOCKED") {
      dist = Math.min(totalKm, dist + 2);
      advanceMin((2 / 40) * 60);
      await ping("WB-01", heroId, pointAtDistance(r1, dist));
      hero = await ambState("WB-01");
      const eta = hero?.etaMin;
      etaSequence.push(eta ?? null);
      if (
        firstInWindowState === null &&
        Number.isFinite(eta) &&
        eta <= config.LOCK_WINDOW_MIN
      ) {
        firstInWindowState = hero?.state;
      }
    }
    assert(
      firstInWindowState === "PRE_ACCEPTED",
      `WB-01 not locked after ONE in-window ping (got ${firstInWindowState})`,
      failures,
    );
    const lockIndex = etaSequence.length - 1;
    assert(
      Number.isFinite(etaSequence[lockIndex]) &&
        etaSequence[lockIndex] <= config.LOCK_WINDOW_MIN &&
        Number.isFinite(etaSequence[lockIndex - 1]) &&
        etaSequence[lockIndex - 1] <= config.LOCK_WINDOW_MIN,
      `WB-01 LOCKED only after TWO consecutive in-window pings (eta ...${etaSequence
        .slice(-3)
        .map((v) => (v === null ? "?" : Math.round(v)))
        .join(", ")})`,
      failures,
    );
    assert(hero?.acceptedHospitalId === "HOSP-B", "WB-01 locked at HOSP-B", failures);
    assert(typeof hero?.pass === "string" && hero.pass.length > 0, "WB-01 holds a signed pass", failures);
    const oldPass = hero.pass;
    data = await overview();
    assert(
      poolOf(data, "HOSP-B", "L3_VENT")?.vacant === 1,
      "HOSP-B L3_VENT vacant drops to 1 on lock",
      failures,
    );

    console.log(`[${runLabel}] race for the last bed at HOSP-C`);
    const raceRegs = ["WB-02", "WB-03", "WB-04"];
    const raceCreates = await Promise.all(
      raceRegs.map((reg) => {
        const member = story.cast.find((m) => m.reg === reg);
        return create(reg, "L3_VENT", pointAtDistance(routes[member.routeId].points, 0));
      }),
    );
    assert(raceCreates.every((c) => c.status < 300), "all racers created", failures);
    const raceStates = await Promise.all(raceRegs.map((reg) => ambState(reg)));
    await Promise.all(
      raceStates.map((state) =>
        api("POST", `/api/hospital/offers/${state.id}/accept`, hospToken("HOSP-C"), {}),
      ),
    );
    data = await overview();
    const racersNow = (data.ambulances ?? []).filter((a) => raceRegs.includes(a.vehicleReg));
    const lockedAtC = racersNow.filter((a) => a.state === "LOCKED" && a.acceptedHospitalId === "HOSP-C");
    assert(lockedAtC.length === 1, `exactly 1 racer LOCKED at HOSP-C (got ${lockedAtC.length})`, failures);
    assert(
      poolOf(data, "HOSP-C", "L3_VENT")?.locked === 1,
      "HOSP-C L3_VENT locked == 1",
      failures,
    );

    console.log(`[${runLabel}] ER Full handoff`);
    const erFull = await api("POST", `/api/hospital/requests/${heroId}/er-full`, hospToken("HOSP-B"), {
      sisterHospitalId: "HOSP-E",
    });
    assert(erFull.status < 300, `ER Full accepted (got ${erFull.status} ${erFull.body?.error ?? ""})`, failures);
    hero = await ambState("WB-01");
    assert(hero?.state === "OFFERED", `WB-01 back to OFFERED after ER Full (got ${hero?.state})`, failures);
    assert(hero?.lockEpoch === 1, `lockEpoch incremented to 1 (got ${hero?.lockEpoch})`, failures);
    assert(
      (hero?.offers ?? []).some((o) => o.hospitalId === "HOSP-E" && o.status === "PENDING"),
      "sister offer PENDING at HOSP-E",
      failures,
    );
    data = await overview();
    assert(
      poolOf(data, "HOSP-B", "L3_VENT")?.locked === 0,
      "HOSP-B lock released by ER Full (one bed held total)",
      failures,
    );
    const staleScan = await api("POST", "/api/gate/scan", hospToken("HOSP-B"), { pass: oldPass });
    assert(
      staleScan.status >= 400 &&
        ["PASS_STALE_EPOCH", "PASS_WRONG_HOSPITAL", "NOT_LOCKED"].includes(staleScan.body?.error),
      `old pass refused at the gate (got ${staleScan.status} ${staleScan.body?.error})`,
      failures,
    );

    console.log(`[${runLabel}] sister accept + gate scan`);
    await acceptAt("WB-01", "HOSP-E");
    hero = await ambState("WB-01");
    if (hero?.state === "PRE_ACCEPTED") {
      // Drive toward the sister hospital at 40 km/h until the lock window
      // hysteresis (2 consecutive in-window pings) locks the bed.
      const targetE = hospitalById["HOSP-E"].coordinates;
      let position = pointAtDistance(r1, dist);
      for (let i = 0; i < 12 && hero?.state !== "LOCKED"; i += 1) {
        const remaining = haversineKm(position, targetE);
        const stepKm = Math.min(2, remaining);
        const fraction = remaining > 0 ? stepKm / remaining : 0;
        position = {
          lat: position.lat + (targetE.lat - position.lat) * fraction,
          lng: position.lng + (targetE.lng - position.lng) * fraction,
        };
        advanceMin((stepKm / 40) * 60);
        await ping("WB-01", heroId, position);
        hero = await ambState("WB-01");
      }
    }
    assert(
      hero?.state === "LOCKED" && hero?.acceptedHospitalId === "HOSP-E",
      `WB-01 LOCKED at sister HOSP-E (got ${hero?.state}@${hero?.acceptedHospitalId})`,
      failures,
    );
    const newPass = hero?.pass;
    assert(typeof newPass === "string" && newPass !== oldPass, "new pass issued at HOSP-E", failures);
    if (hero?.state === "LOCKED") {
      const epochScan = await api("POST", "/api/gate/scan", hospToken("HOSP-B"), { pass: oldPass });
      assert(
        epochScan.status >= 400 &&
          ["PASS_STALE_EPOCH", "PASS_WRONG_HOSPITAL"].includes(epochScan.body?.error),
        `old pass refused after handoff (got ${epochScan.status} ${epochScan.body?.error})`,
        failures,
      );
    }
    const scan = await api("POST", "/api/gate/scan", hospToken("HOSP-E"), { pass: newPass });
    assert(scan.status < 300, `gate scan accepted (got ${scan.status} ${scan.body?.error ?? ""})`, failures);
    hero = await ambState("WB-01");
    assert(hero === null || hero?.state !== "LOCKED", "WB-01 no longer LOCKED after gate scan", failures);
    const rescan = await api("POST", "/api/gate/scan", hospToken("HOSP-E"), { pass: newPass });
    assert(rescan.status >= 400, `second scan rejected (${rescan.status} ${rescan.body?.error})`, failures);

    console.log(`[${runLabel}] silent ambulance`);
    const r5 = routes.R5.points;
    const silentCreated = await create("WB-05", "L2_ICU", pointAtDistance(r5, 0));
    assert(silentCreated.status < 300, "WB-05 created", failures);
    const silentId = silentCreated.body.request.id;
    await acceptAt("WB-05", "HOSP-A");
    let silentDist = 0;
    let silent = await ambState("WB-05");
    // Adaptive steps: coarse while far, 1 km inside ~35 min ETA so the lock
    // lands with ETA still over ETA_CLOSE_MIN (auto-release eligible).
    for (let i = 0; i < 200 && silent?.state !== "LOCKED"; i += 1) {
      const stepKm = Number.isFinite(silent?.etaMin) && silent.etaMin <= 35 ? 1 : 3;
      silentDist += stepKm;
      advanceMin((stepKm / 40) * 60);
      await ping("WB-05", silentId, pointAtDistance(r5, silentDist));
      silent = await ambState("WB-05");
    }
    assert(silent?.state === "LOCKED", `WB-05 LOCKED before going silent (got ${silent?.state})`, failures);
    assert(
      Number.isFinite(silent?.etaMin) && silent.etaMin > config.ETA_CLOSE_MIN,
      `WB-05 last ETA ${silent?.etaMin} min is over ${config.ETA_CLOSE_MIN} (auto-release eligible)`,
      failures,
    );
    advanceMin(config.SILENT_MIN + 1);
    await watchdog.tick();
    silent = await ambState("WB-05");
    assert(silent?.state === "LOCKED", "WB-05 still LOCKED after SILENT_MIN (prompt, no release)", failures);
    advanceMin(config.RELEASE_MIN);
    await watchdog.tick();
    silent = await ambState("WB-05");
    // EXPIRED is final, so the ambulance state endpoint has no active request.
    assert(
      silent === null,
      "WB-05 auto-released after RELEASE_MIN silence (no active request)",
      failures,
    );
    const auditNow = (await api("GET", "/api/admin/audit", adminToken)).body;
    assert(
      (auditNow?.events ?? []).some(
        (event) => event.reasonCode === "AUTO_RELEASE" && event.requestId === silentId,
      ),
      "AUTO_RELEASE audit event recorded for WB-05",
      failures,
    );

    console.log(`[${runLabel}] aging counts + audit`);
    advanceMin(200);
    data = await overview();
    const cBefore = poolOf(data, "HOSP-C", "L3_VENT");
    assert(
      ["AGING", "STALE"].includes(cBefore?.freshness),
      `HOSP-C pool aged out of FRESH (got ${cBefore?.freshness})`,
      failures,
    );
    const verify = await api("POST", "/api/hospital/pools/L3_VENT/verify", hospToken("HOSP-C"), {});
    assert(verify.status < 300, "nodal Verify accepted at HOSP-C", failures);
    data = await overview();
    assert(
      poolOf(data, "HOSP-C", "L3_VENT")?.freshness === "FRESH",
      "HOSP-C pool FRESH after Verify",
      failures,
    );
    const verified = await api("POST", "/api/admin/audit/verify", adminToken, {});
    assert(verified.body?.ok === true, `audit chain verifies (seq ${verified.body?.seq})`, failures);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  return failures;
}

const allFailures = [];
for (const label of ["run-1", "run-2"]) {
  const failures = await runStory(label);
  allFailures.push(...failures.map((f) => `[${label}] ${f}`));
}

console.log("");
if (allFailures.length) {
  console.error(`scenario:check FAILED with ${allFailures.length} assertion failure(s):`);
  for (const failure of allFailures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log("scenario:check PASS (twice in a row).");
