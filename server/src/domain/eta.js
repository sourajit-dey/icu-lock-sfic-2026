import { config as defaultConfig } from "../config.js";
import { DomainError, invalidTime } from "./errors.js";

/**
 * ETA and GPS hygiene (AGENT.md §7.1). Pure: every function takes the tracking
 * snapshot it needs and returns a new one. No clock, no network.
 *
 * Tracking snapshot shape:
 *   { lastPing: {lat, lng, ts} | null, smoothedSpeedKmh: number | null,
 *     validPings: number, anomalyFlag: boolean }
 */

const EARTH_RADIUS_KM = 6371;

const toRadians = (degrees) => (degrees * Math.PI) / 180;

export function isCoordinate(point) {
  return (
    point !== null &&
    typeof point === "object" &&
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lng >= -180 &&
    point.lng <= 180
  );
}

export function haversineKm(a, b) {
  if (!isCoordinate(a) || !isCoordinate(b)) {
    throw new DomainError("INVALID_COORDINATE", "Both points need a finite lat and lng");
  }
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Straight-line distance scaled to road distance. */
export function roadDistanceKm(a, b, config = defaultConfig) {
  return haversineKm(a, b) * config.ROAD_FACTOR;
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createTracking() {
  return {
    lastPing: null,
    smoothedSpeedKmh: null,
    validPings: 0,
    anomalyFlag: false,
  };
}

function normalisePing(ping) {
  return { lat: ping.lat, lng: ping.lng, ts: ping.ts };
}

/**
 * Feeds one ping into the tracker.
 *
 * Returns { accepted, reason, impliedKmh, tracking }.
 *   reason: OK | INVALID_PING | OUT_OF_ORDER | JUMP
 *
 * A rejected jump still sets `anomalyFlag`: the position is not trusted, and
 * the flag later blocks auto-release.
 */
export function applyPing(tracking, ping, config = defaultConfig) {
  if (!ping || !isCoordinate(ping) || !Number.isFinite(ping.ts)) {
    return { accepted: false, reason: "INVALID_PING", impliedKmh: null, tracking };
  }

  if (tracking.lastPing && ping.ts <= tracking.lastPing.ts) {
    return { accepted: false, reason: "OUT_OF_ORDER", impliedKmh: null, tracking };
  }

  let impliedKmh = null;
  if (tracking.lastPing) {
    const km = haversineKm(tracking.lastPing, ping);
    const hours = (ping.ts - tracking.lastPing.ts) / 3_600_000;
    impliedKmh = hours > 0 ? km / hours : Infinity;
    if (!Number.isFinite(impliedKmh) || impliedKmh > config.JUMP_KMH) {
      return {
        accepted: false,
        reason: "JUMP",
        impliedKmh,
        tracking: { ...tracking, anomalyFlag: true },
      };
    }
  }

  let smoothedSpeedKmh = tracking.smoothedSpeedKmh;
  if (impliedKmh !== null) {
    const sample = clamp(impliedKmh, config.SPEED_MIN_KMH, config.SPEED_MAX_KMH);
    smoothedSpeedKmh =
      smoothedSpeedKmh === null
        ? sample
        : clamp(
            config.SPEED_EMA_ALPHA * sample +
              (1 - config.SPEED_EMA_ALPHA) * smoothedSpeedKmh,
            config.SPEED_MIN_KMH,
            config.SPEED_MAX_KMH,
          );
  }

  return {
    accepted: true,
    reason: "OK",
    impliedKmh,
    tracking: {
      lastPing: normalisePing(ping),
      smoothedSpeedKmh,
      validPings: tracking.validPings + 1,
      anomalyFlag: tracking.anomalyFlag,
    },
  };
}

/**
 * Until three valid pings exist there is no trustworthy trend, so the fleet
 * average is used (AGENT.md §7.1).
 */
export function effectiveSpeedKmh(tracking, config = defaultConfig) {
  if (tracking.validPings < 3 || tracking.smoothedSpeedKmh === null) {
    return config.AVG_SPEED_KMH;
  }
  return tracking.smoothedSpeedKmh;
}

export function etaMinutes(distanceKm, speedKmh) {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new DomainError(
      "INVALID_DISTANCE",
      `distanceKm must be a non-negative number (got ${String(distanceKm)})`,
    );
  }
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new DomainError(
      "INVALID_SPEED",
      `speedKmh must be positive (got ${String(speedKmh)})`,
    );
  }
  return (distanceKm / speedKmh) * 60;
}

/**
 * ETA to one hospital from the last known position.
 * Returns null when there is no usable ping.
 */
export function etaTo(hospital, tracking, config = defaultConfig) {
  if (!tracking.lastPing) return null;
  const distanceKm = roadDistanceKm(
    tracking.lastPing,
    hospital.coordinates,
    config,
  );
  const speedKmh = effectiveSpeedKmh(tracking, config);
  return { distanceKm, speedKmh, etaMin: etaMinutes(distanceKm, speedKmh) };
}

export function insideLockWindow(etaMin, config = defaultConfig) {
  return Number.isFinite(etaMin) && etaMin <= config.LOCK_WINDOW_MIN;
}

/** True when the ambulance actually got closer since the previous ping. */
export function isProgressing(previousKm, nextKm) {
  return (
    Number.isFinite(previousKm) &&
    Number.isFinite(nextKm) &&
    nextKm < previousKm - 0.01
  );
}

/** Lock lifetime: ETA + buffer, in epoch milliseconds. */
export function lockDeadline(now, etaMin, config = defaultConfig) {
  if (!Number.isFinite(now)) throw invalidTime(now);
  const eta = Number.isFinite(etaMin) ? etaMin : config.LOCK_WINDOW_MIN;
  return Math.round(now + (eta + config.LOCK_BUFFER_MIN) * 60_000);
}
