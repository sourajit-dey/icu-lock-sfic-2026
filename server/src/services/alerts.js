import { config as defaultConfig } from "../config.js";
import { FRESHNESS, ageMinutes, freshnessOf } from "../domain/freshness.js";
import { STATE } from "../domain/state.js";

/**
 * Derived alerts (AGENT.md §12.3). Pure: the caller passes the snapshot and the
 * clock, so the same state always produces the same alert list.
 *
 * Nothing is stored. That matters: an alert disappears as soon as its condition
 * does, which is the honest behaviour for "a count is stale" or "a lock is
 * about to expire".
 *
 * SILENT is not a request state in the domain (it is derived by the watchdog),
 * so the silent-ambulance alert is computed from the last ping here. P4's
 * watchdog uses the same condition and adds the Keep lock / Release prompt.
 */

const LOCK_WARNING_MS = 5 * 60_000;
const ER_FULL_WINDOW_MS = 30 * 60_000;
const REJECTED_WINDOW_MS = 30 * 60_000;

const ALERT = Object.freeze({
  STALE_COUNT: "STALE_COUNT",
  SILENT_AMBULANCE: "SILENT_AMBULANCE",
  GPS_ANOMALY: "GPS_ANOMALY",
  LOCK_EXPIRING: "LOCK_EXPIRING",
  ER_FULL: "ER_FULL",
  REJECTED_ALL: "REJECTED_ALL",
});

export const ALERT_TYPES = Object.freeze(Object.values(ALERT));

function alert(type, { at, severity = "warn", ...fields }) {
  return {
    id: [type, fields.hospitalId, fields.bedClass, fields.requestId]
      .filter(Boolean)
      .join(":"),
    type,
    severity,
    at: Number.isFinite(at) ? at : null,
    ...fields,
  };
}

export function deriveAlerts({
  hospitals = [],
  requests = [],
  now,
  silentMs = null,
  config = defaultConfig,
} = {}) {
  if (!Number.isFinite(now)) {
    throw new Error("deriveAlerts needs a finite now");
  }
  const silentAfterMs = silentMs ?? config.SILENT_MIN * 60_000;
  const alerts = [];

  for (const hospital of hospitals) {
    for (const [bedClass, pool] of Object.entries(hospital.pools ?? {})) {
      const level = freshnessOf(pool.verifiedAt, now, config);
      if (level === FRESHNESS.STALE) {
        const age = ageMinutes(pool.verifiedAt, now);
        alerts.push(
          alert(ALERT.STALE_COUNT, {
            at: pool.verifiedAt ?? 0,
            severity: "warn",
            hospitalId: hospital.id,
            bedClass,
            ageMin: Number.isFinite(age) ? Math.floor(age) : null,
          }),
        );
      }
    }
  }

  for (const request of requests) {
    const active =
      request.state === STATE.OFFERED ||
      request.state === STATE.PRE_ACCEPTED ||
      request.state === STATE.LOCKED;

    if (request.anomalyFlag) {
      alerts.push(
        alert(ALERT.GPS_ANOMALY, {
          at: request.updatedAt,
          severity: "warn",
          requestId: request.id,
          vehicleReg: request.vehicleReg,
        }),
      );
    }

    if (active && request.state !== STATE.OFFERED && request.lastPing) {
      const silentFor = now - request.lastPing.ts;
      if (silentFor >= silentAfterMs) {
        alerts.push(
          alert(ALERT.SILENT_AMBULANCE, {
            at: request.lastPing.ts,
            severity: "bad",
            requestId: request.id,
            vehicleReg: request.vehicleReg,
            minutes: Math.floor(silentFor / 60_000),
          }),
        );
      }
    }

    if (
      request.state === STATE.LOCKED &&
      Number.isFinite(request.lockExpiresAt) &&
      request.lockExpiresAt - now <= LOCK_WARNING_MS
    ) {
      alerts.push(
        alert(ALERT.LOCK_EXPIRING, {
          at: request.lockExpiresAt,
          severity: "warn",
          requestId: request.id,
          vehicleReg: request.vehicleReg,
          minutes: Math.max(0, Math.ceil((request.lockExpiresAt - now) / 60_000)),
        }),
      );
    }

    if (
      Number.isFinite(request.erFullAt) &&
      now - request.erFullAt <= ER_FULL_WINDOW_MS
    ) {
      alerts.push(
        alert(ALERT.ER_FULL, {
          at: request.erFullAt,
          severity: "warn",
          requestId: request.id,
          vehicleReg: request.vehicleReg,
        }),
      );
    }

    if (
      request.state === STATE.REJECTED_ALL &&
      now - request.updatedAt <= REJECTED_WINDOW_MS
    ) {
      alerts.push(
        alert(ALERT.REJECTED_ALL, {
          at: request.updatedAt,
          severity: "bad",
          requestId: request.id,
          vehicleReg: request.vehicleReg,
        }),
      );
    }
  }

  alerts.sort(
    (a, b) =>
      (b.at ?? 0) - (a.at ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return alerts;
}
