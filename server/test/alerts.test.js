import { describe, expect, it } from "vitest";

import { config } from "../src/config.js";
import { makePool } from "../src/domain/pools.js";
import { deriveAlerts } from "../src/services/alerts.js";
import { MINUTE, NOW } from "./helpers/domain.js";

function hospital(verifiedAt = NOW) {
  return {
    id: "h1",
    name: "Ruby Hall",
    pools: {
      L3_VENT: makePool({
        bedClass: "L3_VENT",
        capacity: 2,
        verifiedAt,
        verifiedBy: "NODAL",
      }),
    },
  };
}

const request = (overrides = {}) => ({
  id: "req-1",
  vehicleReg: "WB-01",
  bedClass: "L3_VENT",
  state: "OFFERED",
  lastPing: null,
  anomalyFlag: false,
  lockExpiresAt: null,
  erFullAt: null,
  updatedAt: NOW,
  ...overrides,
});

describe("deriveAlerts", () => {
  it("says nothing when everything is fresh and quiet", () => {
    expect(
      deriveAlerts({ hospitals: [hospital()], requests: [], now: NOW, config }),
    ).toEqual([]);
  });

  it("raises STALE_COUNT only for a stale pool", () => {
    const alerts = deriveAlerts({
      hospitals: [hospital(NOW - 400 * MINUTE)],
      requests: [],
      now: NOW,
      config,
    });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      type: "STALE_COUNT",
      hospitalId: "h1",
      bedClass: "L3_VENT",
      severity: "warn",
      ageMin: 400,
    });
  });

  it("raises LOCK_EXPIRING and SILENT_AMBULANCE from one locked request", () => {
    const alerts = deriveAlerts({
      hospitals: [hospital()],
      requests: [
        request({
          state: "LOCKED",
          lockExpiresAt: NOW + 2 * MINUTE,
          lastPing: { lat: 0, lng: 0, ts: NOW - 5 * MINUTE },
        }),
      ],
      now: NOW,
      config,
    });
    const types = alerts.map((alert) => alert.type);
    expect(types).toContain("LOCK_EXPIRING");
    expect(types).toContain("SILENT_AMBULANCE");
    expect(alerts.find((alert) => alert.type === "LOCK_EXPIRING").minutes).toBe(2);
    expect(alerts.find((alert) => alert.type === "SILENT_AMBULANCE").minutes).toBe(5);
  });

  it("raises GPS_ANOMALY as soon as the flag is set", () => {
    const alerts = deriveAlerts({
      hospitals: [hospital()],
      requests: [request({ anomalyFlag: true })],
      now: NOW,
      config,
    });
    expect(alerts.map((alert) => alert.type)).toEqual(["GPS_ANOMALY"]);
  });

  it("raises ER_FULL for 30 minutes after a handoff", () => {
    const recent = deriveAlerts({
      hospitals: [hospital()],
      requests: [request({ erFullAt: NOW - 5 * MINUTE })],
      now: NOW,
      config,
    });
    expect(recent.some((alert) => alert.type === "ER_FULL")).toBe(true);

    const old = deriveAlerts({
      hospitals: [hospital()],
      requests: [request({ erFullAt: NOW - 31 * MINUTE })],
      now: NOW,
      config,
    });
    expect(old.some((alert) => alert.type === "ER_FULL")).toBe(false);
  });

  it("raises REJECTED_ALL only for a recent final request", () => {
    const recent = deriveAlerts({
      hospitals: [hospital()],
      requests: [
        request({ state: "REJECTED_ALL", updatedAt: NOW - 5 * MINUTE }),
      ],
      now: NOW,
      config,
    });
    expect(recent.map((alert) => alert.type)).toEqual(["REJECTED_ALL"]);
    expect(recent[0].severity).toBe("bad");

    const old = deriveAlerts({
      hospitals: [hospital()],
      requests: [
        request({ state: "REJECTED_ALL", updatedAt: NOW - 60 * MINUTE }),
      ],
      now: NOW,
      config,
    });
    expect(old).toEqual([]);
  });

  it("sorts newest first and gives each alert a stable id", () => {
    const alerts = deriveAlerts({
      hospitals: [hospital(NOW - 400 * MINUTE)],
      requests: [
        request({ state: "REJECTED_ALL", updatedAt: NOW - MINUTE }),
        request({ id: "req-2", anomalyFlag: true }),
      ],
      now: NOW,
      config,
    });
    expect(alerts.map((alert) => alert.id)).toEqual([
      "GPS_ANOMALY:req-2",
      "REJECTED_ALL:req-1",
      "STALE_COUNT:h1:L3_VENT",
    ]);
  });
});
