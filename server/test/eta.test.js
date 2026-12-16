import { describe, expect, it } from "vitest";

import {
  applyPing,
  createTracking,
  effectiveSpeedKmh,
  etaMinutes,
  etaTo,
  haversineKm,
  insideLockWindow,
  isProgressing,
  lockDeadline,
  roadDistanceKm,
} from "../src/domain/eta.js";

const T0 = Date.UTC(2026, 0, 1, 9, 0, 0);
const ping = (lat, lng, ts) => ({ lat, lng, ts });
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Implied speed for a leg, clamped the same way eta.js clamps a sample. */
function sampleKmh(a, b, dtMs) {
  return clamp(haversineKm(a, b) / (dtMs / 3_600_000), 15, 80);
}

describe("haversine", () => {
  it("is zero for the same point", () => {
    expect(haversineKm({ lat: 22.57, lng: 88.36 }, { lat: 22.57, lng: 88.36 })).toBe(0);
  });

  it("is about 111 km for one degree of latitude", () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
  });

  it("rejects a coordinate without a finite lat or lng", () => {
    expect(() => haversineKm({ lat: 0, lng: 0 }, { lat: "x", lng: 1 })).toThrowError(
      /finite lat and lng/,
    );
  });
});

describe("road distance", () => {
  it("scales the straight line by ROAD_FACTOR", () => {
    const a = { lat: 0, lng: 0 };
    const b = { lat: 0, lng: 1 };
    expect(roadDistanceKm(a, b)).toBeCloseTo(haversineKm(a, b) * 1.4, 6);
  });
});

describe("applyPing", () => {
  it("accepts a first ping without inventing a speed", () => {
    const result = applyPing(createTracking(), ping(0, 0, T0));
    expect(result.accepted).toBe(true);
    expect(result.tracking.validPings).toBe(1);
    expect(result.tracking.smoothedSpeedKmh).toBeNull();
    expect(result.tracking.lastPing).toEqual({ lat: 0, lng: 0, ts: T0 });
  });

  it("rejects an invalid ping", () => {
    const result = applyPing(createTracking(), { lat: 0, lng: 0 });
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe("INVALID_PING");
  });

  it("ignores a ping with the same timestamp", () => {
    const first = applyPing(createTracking(), ping(0, 0, T0));
    const second = applyPing(first.tracking, ping(0.01, 0, T0));
    expect(second.accepted).toBe(false);
    expect(second.reason).toBe("OUT_OF_ORDER");
    expect(second.tracking).toBe(first.tracking);
  });

  it("ignores an older ping", () => {
    const first = applyPing(createTracking(), ping(0, 0, T0));
    const second = applyPing(first.tracking, ping(0.01, 0, T0 - 5_000));
    expect(second.accepted).toBe(false);
    expect(second.reason).toBe("OUT_OF_ORDER");
  });

  it("smoothes with an exponential moving average", () => {
    const p1 = applyPing(createTracking(), ping(0, 0, T0));
    const p2 = applyPing(p1.tracking, ping(0.01, 0, T0 + 60_000));
    const firstSample = sampleKmh({ lat: 0, lng: 0 }, { lat: 0.01, lng: 0 }, 60_000);
    expect(p2.tracking.smoothedSpeedKmh).toBeCloseTo(firstSample, 6);

    const p3 = applyPing(p2.tracking, ping(0.03, 0, T0 + 120_000));
    const secondSample = sampleKmh({ lat: 0.01, lng: 0 }, { lat: 0.03, lng: 0 }, 60_000);
    const expected = 0.3 * secondSample + 0.7 * firstSample;
    expect(p3.tracking.smoothedSpeedKmh).toBeCloseTo(expected, 6);
  });

  it("clamps a fast sample to SPEED_MAX_KMH", () => {
    const p1 = applyPing(createTracking(), ping(0, 0, T0));
    // 0.02 degrees in one minute is about 133 km/h: under the jump guard, over the cap.
    const p2 = applyPing(p1.tracking, ping(0.02, 0, T0 + 60_000));
    expect(p2.accepted).toBe(true);
    expect(p2.tracking.smoothedSpeedKmh).toBe(80);
  });

  it("clamps a standstill to SPEED_MIN_KMH", () => {
    const p1 = applyPing(createTracking(), ping(0, 0, T0));
    const p2 = applyPing(p1.tracking, ping(0, 0, T0 + 60_000));
    expect(p2.tracking.smoothedSpeedKmh).toBe(15);
  });

  it("rejects a jump over JUMP_KMH and raises the anomaly flag", () => {
    const p1 = applyPing(createTracking(), ping(0, 0, T0));
    const p2 = applyPing(p1.tracking, ping(0.05, 0, T0 + 60_000)); // ~333 km/h
    expect(p2.accepted).toBe(false);
    expect(p2.reason).toBe("JUMP");
    expect(p2.tracking.anomalyFlag).toBe(true);
    // The jump is rejected, so the last trusted position does not move.
    expect(p2.tracking.lastPing).toEqual(p1.tracking.lastPing);
  });

  it("keeps the anomaly flag once raised", () => {
    const jump = applyPing(createTracking(), ping(0, 0, T0));
    const flagged = applyPing(jump.tracking, ping(0.05, 0, T0 + 60_000));
    const later = applyPing(flagged.tracking, ping(0.001, 0, T0 + 120_000));
    expect(later.accepted).toBe(true);
    expect(later.tracking.anomalyFlag).toBe(true);
  });
});

describe("effective speed", () => {
  it("uses the fleet average until three valid pings exist", () => {
    const p1 = applyPing(createTracking(), ping(0, 0, T0));
    const p2 = applyPing(p1.tracking, ping(0.01, 0, T0 + 60_000));
    expect(effectiveSpeedKmh(p2.tracking)).toBe(40);

    const p3 = applyPing(p2.tracking, ping(0.02, 0, T0 + 120_000));
    expect(effectiveSpeedKmh(p3.tracking)).toBe(p3.tracking.smoothedSpeedKmh);
  });
});

describe("ETA", () => {
  it("is distance divided by speed, in minutes", () => {
    expect(etaMinutes(40, 40)).toBe(60);
    expect(etaMinutes(10, 40)).toBe(15);
  });

  it("refuses a negative distance", () => {
    expect(() => etaMinutes(-1, 40)).toThrowError(/non-negative/);
  });

  it("returns null without a ping", () => {
    expect(etaTo({ coordinates: { lat: 0, lng: 0 } }, createTracking())).toBeNull();
  });

  it("uses road distance and the fleet average early on", () => {
    const p1 = applyPing(createTracking(), ping(0, 0.01, T0));
    const estimate = etaTo({ coordinates: { lat: 0, lng: 0 } }, p1.tracking);
    const km = roadDistanceKm({ lat: 0, lng: 0.01 }, { lat: 0, lng: 0 });
    expect(estimate.distanceKm).toBeCloseTo(km, 6);
    expect(estimate.speedKmh).toBe(40);
    expect(estimate.etaMin).toBeCloseTo((km / 40) * 60, 6);
  });
});

describe("lock window and lifetime", () => {
  it("treats ETA at or under the window as inside", () => {
    expect(insideLockWindow(20)).toBe(true);
    expect(insideLockWindow(30)).toBe(true);
    expect(insideLockWindow(30.0001)).toBe(false);
    expect(insideLockWindow(null)).toBe(false);
  });

  it("locks for ETA plus the buffer", () => {
    expect(lockDeadline(T0, 20)).toBe(T0 + 35 * 60_000);
  });

  it("falls back to the window when ETA is unknown", () => {
    expect(lockDeadline(T0, null)).toBe(T0 + 45 * 60_000);
  });

  it("detects progress with a 10 m dead band", () => {
    expect(isProgressing(10, 9)).toBe(true);
    expect(isProgressing(10, 10.1)).toBe(false);
    expect(isProgressing(10, 9.995)).toBe(false);
    expect(isProgressing(null, 9)).toBe(false);
  });
});
