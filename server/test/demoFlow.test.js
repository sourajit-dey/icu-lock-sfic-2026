import { describe, expect, it } from "vitest";
import request from "supertest";

import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { STATE } from "../src/domain/state.js";
import { createAuth } from "../src/http/auth.js";
import { createCredentials } from "../src/services/credentials.js";
import { createTokens } from "../src/services/tokens.js";
import { createWatchdog } from "../src/services/watchdog.js";
import { createBackgroundFleet } from "../src/sim/background.js";
import { createSimRoutes } from "../src/sim/routes.js";
import {
  hospitalsFromWorld,
  loadAllRoutes,
  loadStory,
  loadWorld,
  pointAtDistance,
  routeLengthKm,
} from "../src/sim/seed.js";
import { createMemoryStore } from "../src/store/memoryStore.js";

const NOW = 1_700_000_000_000;

function makeSimFixture({ simulator = true, clockFn } = {}) {
  let currentNow = NOW;
  const clock = clockFn ?? (() => currentNow);
  const effectiveConfig = {
    ...config,
    SIMULATOR: simulator,
    NODE_ENV: "development",
    IS_PRODUCTION: false,
  };
  const world = loadWorld();
  const story = loadStory();
  const routes = loadAllRoutes();
  const hospitals = hospitalsFromWorld(world, clock());
  const hospitalPins = Object.fromEntries(
    hospitals.map((h, i) => [h.id, `11111${i}`]),
  );
  const vehicles = story.cast.map((c) => c.reg);

  const store = createMemoryStore({ hospitals, clock });
  const tokens = createTokens({ config: effectiveConfig, clock });
  const credentials = createCredentials({
    hospitalPins,
    adminPin: "999999",
    vehicles,
  });

    const simRoutes = simulator
    ? createSimRoutes({
        auth: createAuth({ tokens, credentials }),
        player: { status: () => ({ simulator: true }) },
        config: effectiveConfig,
        routes,
        story,
        store,
        tokens,
        clock,
      })
    : null;

  const app = createApp({
    clock,
    config: effectiveConfig,
    store,
    credentials,
    tokens,
    simulator: simRoutes,
  });

  return {
    app,
    store,
    tokens,
    credentials,
    routes,
    story,
    config: effectiveConfig,
    clock,
    advance: (ms) => {
      currentNow += ms;
    },
  };
}

describe("manual ambulance entry and gated demo features", () => {
  it("returns 404 on /api/ambulance/enter, /api/ambulance/vehicles, and /api/sim/replay/R1 when SIMULATOR is false", async () => {
    const fixture = makeSimFixture({ simulator: false });

    const enter = await request(fixture.app)
      .post("/api/ambulance/enter")
      .send({ ambulanceId: "WB-01" });
    expect(enter.status).toBe(404);
    expect(enter.body).toEqual({ error: "NOT_FOUND" });

    const list = await request(fixture.app).get("/api/ambulance/vehicles");
    expect(list.status).toBe(404);

    const replay = await request(fixture.app).get("/api/sim/replay/R1");
    expect(replay.status).toBe(404);
  });

  it("accepts valid IDs case-insensitively, issues working tokens, and preserves auth checks", async () => {
    const fixture = makeSimFixture({ simulator: true });

    const heroRes = await request(fixture.app)
      .post("/api/ambulance/enter")
      .send({ ambulanceId: "  wb-01  " });
    expect(heroRes.status).toBe(200);
    expect(heroRes.body.vehicleReg).toBe("WB-01");
    expect(heroRes.body.replayRouteId).toBe("R1");
    expect(typeof heroRes.body.token).toBe("string");

    const stateRes = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${heroRes.body.token}`);
    expect(stateRes.status).toBe(200);
    expect(stateRes.body.role).toBe("AMBULANCE");

    const otherRes = await request(fixture.app)
      .post("/api/ambulance/enter")
      .send({ ambulanceId: "wb-06" });
    expect(otherRes.status).toBe(200);
    expect(otherRes.body.vehicleReg).toBe("WB-06");
    expect(otherRes.body.replayRouteId).toBeNull();

    // Forged token check remains enforced on protected routes.
    const badState = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", "Bearer invalid.token");
    expect(badState.status).toBe(401);
  });

  it("rejects unknown ambulance IDs and rate limits excessive attempts", async () => {
    const fixture = makeSimFixture({ simulator: true });

    const unknown = await request(fixture.app)
      .post("/api/ambulance/enter")
      .send({ ambulanceId: "WB-999" });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe("UNKNOWN_AMBULANCE");

    const limit = fixture.config.RATE_LIMITS.ambulanceEnter.limit;
    for (let i = 1; i < limit; i += 1) {
      await request(fixture.app)
        .post("/api/ambulance/enter")
        .send({ ambulanceId: "WB-01" });
    }
    const blocked = await request(fixture.app)
      .post("/api/ambulance/enter")
      .send({ ambulanceId: "WB-01" });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("RATE_LIMITED");
  });

  it("serves short real-time R1 replay and locks hero request immediately when HOSP-B accepts", async () => {
    const fixture = makeSimFixture({ simulator: true });

    const replay = await request(fixture.app).get("/api/sim/replay/R1");
    expect(replay.status).toBe(200);
    expect(replay.body.scenarioSpeed).toBe(1);
    expect(replay.body.speedKmh).toBe(40);
    const lenKm = routeLengthKm(replay.body.points);
    expect(lenKm).toBeGreaterThan(2);
    expect(lenKm).toBeLessThan(4.5);

    const enter = await request(fixture.app)
      .post("/api/ambulance/enter")
      .send({ ambulanceId: "WB-01" });
    const ambToken = enter.body.token;
    const startGps = replay.body.points[0];

    const created = await request(fixture.app)
      .post("/api/requests")
      .set("Authorization", `Bearer ${ambToken}`)
      .send({ bedClass: "L3_VENT", gps: startGps, idempotencyKey: "hero-demo-1" });
    expect(created.status).toBe(201);
    const reqId = created.body.request.id;
    expect(created.body.request.state).toBe(STATE.OFFERED);
    expect(
      created.body.request.offers.some((o) => o.hospitalId === "HOSP-B"),
    ).toBe(true);

    const hospLogin = await request(fixture.app)
      .post("/api/hospital/login")
      .send({ hospitalId: "HOSP-B", pin: "111111" });
    const hospToken = hospLogin.body.token;

    const accept = await request(fixture.app)
      .post(`/api/hospital/offers/${reqId}/accept`)
      .set("Authorization", `Bearer ${hospToken}`)
      .send({});
    expect(accept.status).toBe(200);
    expect(accept.body.request.state).toBe(STATE.LOCKED);
    expect(accept.body.request.etaMin).toBeLessThanOrEqual(
      fixture.config.LOCK_WINDOW_MIN,
    );

    const afterState = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${ambToken}`);
    expect(typeof afterState.body.request.pass).toBe("string");
    const firstEta = afterState.body.request.etaMin;

    // Advance along the short route in real time (40 km/h) and verify ETA drops naturally.
    fixture.advance(90_000);
    const mid = pointAtDistance(replay.body.points, 1.0);
    const p1 = await request(fixture.app)
      .post(`/api/requests/${reqId}/ping`)
      .set("Authorization", `Bearer ${ambToken}`)
      .send({ lat: mid.lat, lng: mid.lng, ts: fixture.clock() });
    expect(p1.status).toBe(200);
    expect(p1.body.request.etaMin).toBeLessThan(firstEta);
  });

  it("auto-starts 3 looping background ambulances as LOCKED with a stale pool alert", async () => {
    const fixture = makeSimFixture({ simulator: true });
    const fleet = createBackgroundFleet({
      store: fixture.store,
      config: fixture.config,
      clock: fixture.clock,
      story: fixture.story,
      routes: fixture.routes,
    });

    await fleet.start();
    try {
      expect(fleet.activeVehicles()).toEqual(["WB-06", "WB-07", "WB-08"]);

      const adminLogin = await request(fixture.app)
        .post("/api/admin/login")
        .send({ pin: "999999" });
      const adminToken = adminLogin.body.token;

      const overview = await request(fixture.app)
        .get("/api/admin/overview")
        .set("Authorization", `Bearer ${adminToken}`);
      expect(overview.status).toBe(200);
      expect(overview.body.ambulances).toHaveLength(3);
      for (const amb of overview.body.ambulances) {
        expect(amb.state).toBe(STATE.LOCKED);
        expect(amb.anomalyFlag).toBe(false);
      }

      // One hospital pool seeds STALE so Alerts & Beds show freshness alerts immediately.
      expect(
        overview.body.alerts.some((a) => a.type === "STALE_COUNT" && a.hospitalId === "HOSP-D"),
      ).toBe(true);

      // Ticking moves the background ambulances smoothly without triggering jump anomalies.
      const beforeLat = overview.body.ambulances[0].lastPing.lat;
      fixture.advance(60_000);
      await fleet.tick();
      const updated = await request(fixture.app)
        .get("/api/admin/overview")
        .set("Authorization", `Bearer ${adminToken}`);
      const wb06 = updated.body.ambulances.find((a) => a.vehicleReg === "WB-06");
      expect(wb06.state).toBe(STATE.LOCKED);
      expect(wb06.anomalyFlag).toBe(false);
      expect(wb06.lastPing.lat).not.toBe(beforeLat);

      const routesRes = await request(fixture.app)
        .get("/api/sim/routes")
        .set("Authorization", `Bearer ${adminToken}`);
      expect(routesRes.status).toBe(200);
      expect(routesRes.body.routes["WB-01"].length).toBe(
        fixture.routes.R1_SHORT.points.length,
      );
      expect(routesRes.body.routes["WB-06"].length).toBeGreaterThan(10);
    } finally {
      fleet.stop();
    }
  });

  it("auto-accepts a manual hero request to PRE_ACCEPTED, then lets hospital explicitly lock it via POST /lock", async () => {
    const fixture = makeSimFixture({ simulator: true });
    fixture.config.SIM_AUTO_ACCEPT_MS = 25;
    const fleet = createBackgroundFleet({
      store: fixture.store,
      config: fixture.config,
      clock: fixture.clock,
      story: fixture.story,
      routes: fixture.routes,
    });

    await fleet.start();
    try {
      const enter = await request(fixture.app)
        .post("/api/ambulance/enter")
        .send({ ambulanceId: "WB-01" });
      const ambToken = enter.body.token;
      const startGps = fixture.routes.R1_SHORT.points[0];

      const created = await request(fixture.app)
        .post("/api/requests")
        .set("Authorization", `Bearer ${ambToken}`)
        .send({ bedClass: "L3_VENT", gps: startGps, idempotencyKey: "auto-accept-lock-1" });
      expect(created.status).toBe(201);
      expect(created.body.request.state).toBe(STATE.OFFERED);
      const reqId = created.body.request.id;

      await new Promise((r) => setTimeout(r, 90));

      const preState = await request(fixture.app)
        .get("/api/state")
        .set("Authorization", `Bearer ${ambToken}`);
      expect(preState.body.request.state).toBe(STATE.PRE_ACCEPTED);
      expect(preState.body.request.acceptedHospitalId).toBe("HOSP-B");
      expect(preState.body.request.pass).toBeNull();

      const hospLogin = await request(fixture.app)
        .post("/api/hospital/login")
        .send({ hospitalId: "HOSP-B", pin: "111111" });
      const hospToken = hospLogin.body.token;

      const lockRes = await request(fixture.app)
        .post(`/api/hospital/requests/${reqId}/lock`)
        .set("Authorization", `Bearer ${hospToken}`)
        .send({});
      expect(lockRes.status).toBe(200);
      expect(lockRes.body.locked).toBe(true);
      expect(lockRes.body.request.state).toBe(STATE.LOCKED);

      const postState = await request(fixture.app)
        .get("/api/state")
        .set("Authorization", `Bearer ${ambToken}`);
      expect(postState.body.request.state).toBe(STATE.LOCKED);
      expect(typeof postState.body.request.pass).toBe("string");
    } finally {
      fleet.stop();
    }
  });

  it("populates 3 hospital offers on refresh and restores them after accidental reject when SIMULATOR is true", async () => {
    const offFixture = makeSimFixture({ simulator: false });
    const offRes = await request(offFixture.app).post("/api/sim/hospital-offers").send({});
    expect(offRes.status).toBe(404);

    const fixture = makeSimFixture({ simulator: true });
    const hospLogin = await request(fixture.app)
      .post("/api/hospital/login")
      .send({ hospitalId: "HOSP-B", pin: "111111" });
    const hospToken = hospLogin.body.token;

    const firstPop = await request(fixture.app)
      .post("/api/sim/hospital-offers")
      .set("Authorization", `Bearer ${hospToken}`)
      .send({});
    expect(firstPop.status).toBe(200);
    expect(firstPop.body.offerRequestIds).toHaveLength(3);

    const state1 = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${hospToken}`);
    expect(state1.body.offers).toHaveLength(3);

    // Accidentally reject the first offer, leaving 2.
    await request(fixture.app)
      .post(`/api/hospital/offers/${state1.body.offers[0].id}/reject`)
      .set("Authorization", `Bearer ${hospToken}`)
      .send({});

    const stateAfterReject = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${hospToken}`);
    expect(stateAfterReject.body.offers).toHaveLength(2);

    // Refresh restores all 3 incoming offers.
    await request(fixture.app)
      .post("/api/sim/hospital-offers")
      .set("Authorization", `Bearer ${hospToken}`)
      .send({});

    const stateRestored = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${hospToken}`);
    expect(stateRestored.body.offers).toHaveLength(3);
  });

  it("updates available bed counts on lock, walk-in -1, +1 Free, verify, and simulated patient no-show auto-unlock", async () => {
    const offFixture = makeSimFixture({ simulator: false });
    const offRes = await request(offFixture.app).post("/api/sim/hospital-expire/nonexistent").send({});
    expect(offRes.status).toBe(404);

    const fixture = makeSimFixture({ simulator: true });
    const watchdog = createWatchdog({
      store: fixture.store,
      config: fixture.config,
      clock: fixture.clock,
    });

    const hospLogin = await request(fixture.app)
      .post("/api/hospital/login")
      .send({ hospitalId: "HOSP-B", pin: "111111" });
    const hospToken = hospLogin.body.token;

    await request(fixture.app)
      .post("/api/sim/hospital-offers")
      .set("Authorization", `Bearer ${hospToken}`)
      .send({});

    const beforeState = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${hospToken}`);
    const targetOffer = beforeState.body.offers.find((o) => o.bedClass === "L2_ICU");
    expect(targetOffer).toBeTruthy();
    const initialPool = beforeState.body.hospital.pools.L2_ICU;

    // 1. Accepting & locking decrements vacant and increments locked.
    const acceptRes = await request(fixture.app)
      .post(`/api/hospital/offers/${targetOffer.id}/accept`)
      .set("Authorization", `Bearer ${hospToken}`)
      .send({});
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.locked).toBe(true);

    const afterLock = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${hospToken}`);
    expect(afterLock.body.hospital.pools.L2_ICU.locked).toBe(initialPool.locked + 1);
    expect(afterLock.body.hospital.pools.L2_ICU.vacant).toBe(initialPool.vacant - 1);

    // 2. Simulated no-show timeout sets 5s countdown, then watchdog auto-unlocks bed.
    const simExp = await request(fixture.app)
      .post(`/api/sim/hospital-expire/${targetOffer.id}`)
      .set("Authorization", `Bearer ${hospToken}`)
      .send({});
    expect(simExp.status).toBe(200);

    fixture.advance(5500);
    await watchdog.tick();

    const afterTimeout = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${hospToken}`);
    expect(afterTimeout.body.hospital.pools.L2_ICU.locked).toBe(initialPool.locked);
    expect(afterTimeout.body.hospital.pools.L2_ICU.vacant).toBe(initialPool.vacant);
    expect(afterTimeout.body.active.some((r) => r.id === targetOffer.id)).toBe(false);
    expect(fixture.store.request(targetOffer.id).state).toBe(STATE.EXPIRED);

    // 3. Offline walk-in (-1), +1 Free discharge, and Verify freshness reset.
    const walkIn = await request(fixture.app)
      .post("/api/hospital/pools/L2_ICU/adjust")
      .set("Authorization", `Bearer ${hospToken}`)
      .send({ delta: -1 });
    expect(walkIn.status).toBe(200);
    expect(walkIn.body.pool.occupied).toBe(initialPool.occupied + 1);
    expect(walkIn.body.pool.vacant).toBe(initialPool.vacant - 1);

    const freed = await request(fixture.app)
      .post("/api/hospital/pools/L2_ICU/adjust")
      .set("Authorization", `Bearer ${hospToken}`)
      .send({ delta: 1 });
    expect(freed.status).toBe(200);
    expect(freed.body.pool.occupied).toBe(initialPool.occupied);
    expect(freed.body.pool.vacant).toBe(initialPool.vacant);

    fixture.advance(400 * 60_000);
    const verified = await request(fixture.app)
      .post("/api/hospital/pools/L2_ICU/verify")
      .set("Authorization", `Bearer ${hospToken}`)
      .send({});
    expect(verified.status).toBe(200);
    expect(verified.body.pool.freshness).toBe("FRESH");
    expect(verified.body.pool.ageMin).toBe(0);
  });

  it("simulates ambulance lock (issuing Gate QR pass) and gate arrival when SIMULATOR is true", async () => {
    const offFixture = makeSimFixture({ simulator: false });
    const offRes = await request(offFixture.app).post("/api/sim/ambulance-lock/x").send({});
    expect(offRes.status).toBe(404);

    const fixture = makeSimFixture({ simulator: true });
    const enter = await request(fixture.app)
      .post("/api/ambulance/enter")
      .send({ ambulanceId: "WB-01" });
    const ambToken = enter.body.token;
    const startGps = fixture.routes.R1_SHORT.points[0];

    const created = await request(fixture.app)
      .post("/api/requests")
      .set("Authorization", `Bearer ${ambToken}`)
      .send({ bedClass: "L3_VENT", gps: startGps, idempotencyKey: "sim-amb-qr-1" });
    expect(created.status).toBe(201);
    const reqId = created.body.request.id;

    const locked = await request(fixture.app)
      .post(`/api/sim/ambulance-lock/${reqId}`)
      .set("Authorization", `Bearer ${ambToken}`)
      .send({});
    expect(locked.status).toBe(200);
    expect(locked.body.request.state).toBe(STATE.LOCKED);
    expect(typeof locked.body.request.pass).toBe("string");

    const arrived = await request(fixture.app)
      .post(`/api/sim/ambulance-arrive/${reqId}`)
      .set("Authorization", `Bearer ${ambToken}`)
      .send({});
    expect(arrived.status).toBe(200);
    expect(arrived.body.request.state).toBe(STATE.OCCUPIED);

    // Resetting while locked frees the bed and allows creating a fresh trip cleanly.
    const req2 = await request(fixture.app)
      .post("/api/requests")
      .set("Authorization", `Bearer ${ambToken}`)
      .send({ bedClass: "L3_VENT", gps: startGps, idempotencyKey: "sim-amb-qr-2" });
    expect(req2.status).toBe(201);
    const lock2 = await request(fixture.app)
      .post(`/api/sim/ambulance-lock/${req2.body.request.id}`)
      .set("Authorization", `Bearer ${ambToken}`)
      .send({});
    expect(lock2.status).toBe(200);

    const resetRes = await request(fixture.app)
      .post("/api/sim/ambulance-reset")
      .set("Authorization", `Bearer ${ambToken}`)
      .send({});
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.cleared).toBe(true);

    const afterState = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${ambToken}`);
    expect(afterState.body.request).toBeNull();
  });
});
