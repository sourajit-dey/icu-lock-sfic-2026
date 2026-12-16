import request from "supertest";

import { createApp } from "../../src/app.js";
import { config } from "../../src/config.js";
import { makePool } from "../../src/domain/pools.js";
import { createCredentials } from "../../src/services/credentials.js";
import { createTokens } from "../../src/services/tokens.js";
import { createMemoryStore } from "../../src/store/memoryStore.js";
import { NOW } from "./domain.js";

/**
 * A complete app with three hospitals, a fourth that is never in the fan-out,
 * known PINs and an injectable clock. Every API test builds its own fixture, so
 * rate limits and audit chains never leak between tests.
 */

export const HOSPITAL_PIN = "246810";
export const ADMIN_PIN = "135790";
export const VEHICLES = ["WB-01", "WB-02", "WB-03", "WB-04"];

function pool(bedClass, capacity, overrides = {}) {
  return makePool({
    bedClass,
    capacity,
    occupied: 0,
    locked: 0,
    verifiedAt: NOW,
    verifiedBy: "NODAL",
    ...overrides,
  });
}

function pools({ l3 = 2, l2 = 2, sister = 1 } = {}) {
  return {
    L3_VENT: pool("L3_VENT", l3),
    L2_ICU: pool("L2_ICU", l2),
    SISTER_QUOTA: pool("SISTER_QUOTA", sister),
  };
}

/**
 * h1 is about 2 km away (accepting locks immediately), h2 about 28 km and h3
 * about 56 km (both outside LOCK_WINDOW_MIN, so accepting pre-accepts). h4 is
 * far enough to rank last and never receive a top-three offer.
 */
export function makeHospitals() {
  return [
    {
      id: "h1",
      name: "Ruby Hall",
      capabilities: ["NEURO_CT"],
      coordinates: { lat: 0, lng: 0.02 },
      sisterHospitalId: "h2",
      pools: pools({ l3: 2 }),
    },
    {
      id: "h2",
      name: "Sahyadri",
      capabilities: ["CARDIAC_CATH"],
      coordinates: { lat: 0, lng: 0.25 },
      sisterHospitalId: "h1",
      pools: pools({ l3: 3 }),
    },
    {
      id: "h3",
      name: "Jehangir",
      capabilities: [],
      coordinates: { lat: 0, lng: 0.5 },
      sisterHospitalId: "h1",
      pools: pools({ l3: 1 }),
    },
    {
      id: "h4",
      name: "Distant",
      capabilities: [],
      coordinates: { lat: 0, lng: 1 },
      sisterHospitalId: "h1",
      pools: pools({ l3: 2 }),
    },
  ];
}

export function createFixture({
  now = NOW,
  hospitals = makeHospitals(),
  pin = HOSPITAL_PIN,
  adminPin = ADMIN_PIN,
  vehicles = VEHICLES,
  photos,
  ocr,
} = {}) {
  const state = { now };
  const clock = () => state.now;

  const credentials = createCredentials({
    hospitalPins: Object.fromEntries(hospitals.map((hospital) => [hospital.id, pin])),
    adminPin,
    vehicles,
  });
  const store = createMemoryStore({ hospitals, clock });
  const tokens = createTokens({ config, clock });
  const app = createApp({
    store,
    credentials,
    tokens,
    config,
    clock,
    ...(photos ? { photos } : {}),
    ...(ocr ? { ocr } : {}),
  });

  return {
    app,
    store,
    credentials,
    tokens,
    config,
    photos: app.locals.photos,
    ocr: app.locals.ocr,
    pin,
    adminPin,
    now: () => state.now,
    advance(ms) {
      state.now += ms;
    },
    setNow(value) {
      state.now = value;
    },
    asAmbulance(vehicleReg) {
      return { Authorization: `Bearer ${tokens.issueAmbulanceToken(vehicleReg)}` };
    },
    asHospital(hospitalId) {
      return { Authorization: `Bearer ${tokens.issueHospitalToken(hospitalId)}` };
    },
    asAdmin() {
      return { Authorization: `Bearer ${tokens.issueAdminToken()}` };
    },
    loginHospital(hospitalId = "h1", pinValue = pin) {
      return request(app)
        .post("/api/hospital/login")
        .send({ hospitalId, pin: pinValue });
    },
    loginAdmin(pinValue = adminPin) {
      return request(app).post("/api/admin/login").send({ pin: pinValue });
    },
    /** Creates an L3 request at the origin with the first GPS ping. */
    createRequest(vehicleReg = "WB-01", body = {}) {
      return request(app)
        .post("/api/requests")
        .set(this.asAmbulance(vehicleReg))
        .send({
          bedClass: "L3_VENT",
          gps: { lat: 0, lng: 0 },
          ...body,
        });
    },
  };
}
