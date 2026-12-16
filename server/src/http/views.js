import { etaTo } from "../domain/eta.js";
import { STATE, isActive } from "../domain/state.js";
import { deriveAlerts } from "../services/alerts.js";
import { presentAlert, presentHospital, presentRequest } from "./presenters.js";

/**
 * Read models shared by `GET /api/state`, the hospital console and the admin
 * dashboard. Keeping them here means the REST snapshot and the P4 socket
 * snapshot describe the same state the same way.
 */

const iso = (value) => new Date(value).toISOString();

function trackingOf(request) {
  return {
    lastPing: request.lastPing,
    smoothedSpeedKmh: request.smoothedSpeedKmh,
    validPings: request.validPings,
    anomalyFlag: request.anomalyFlag,
  };
}

export function hospitalView(store, hospitalId, now, config) {
  const hospital = store.hospital(hospitalId);
  const requests = store.requests();

  const offers = requests.filter(
    (request) =>
      request.state === STATE.OFFERED &&
      request.offers.some(
        (offer) => offer.hospitalId === hospitalId && offer.status === "PENDING",
      ),
  );
  const active = requests.filter(
    (request) =>
      (request.state === STATE.PRE_ACCEPTED || request.state === STATE.LOCKED) &&
      request.acceptedHospitalId === hospitalId,
  );

  const relevantIds = new Set([...offers, ...active].map((request) => request.id));
  const alerts = deriveAlerts({
    hospitals: hospital ? [hospital] : [],
    requests,
    now,
    config,
  }).filter((alert) => !alert.requestId || relevantIds.has(alert.requestId));

  /** The offer card shows the ETA from the ambulance to *this* hospital. */
  const withOwnEta = (request) => {
    if (!hospital) return request;
    const estimate = etaTo(hospital, trackingOf(request), config);
    return estimate ? { ...request, etaMin: estimate.etaMin } : request;
  };

  return {
    role: "HOSPITAL",
    hospital: hospital ? presentHospital(hospital, now) : null,
    offers: offers.map((request) =>
      presentRequest(withOwnEta(request), { role: "HOSPITAL", hospitalId, now }),
    ),
    active: active.map((request) =>
      presentRequest(withOwnEta(request), { role: "HOSPITAL", hospitalId, now }),
    ),
    alerts: alerts.map(presentAlert),
    seq: store.seq,
    serverTime: iso(now),
  };
}

export function adminOverviewView(store, now, config) {
  const snapshot = store.snapshot();
  const alerts = deriveAlerts({
    hospitals: snapshot.hospitals,
    requests: snapshot.requests,
    now,
    config,
  });

  return {
    role: "ADMIN",
    hospitals: snapshot.hospitals.map((hospital) => presentHospital(hospital, now)),
    ambulances: snapshot.requests
      .filter((request) => isActive(request.state))
      .map((request) => presentRequest(request, { role: "ADMIN", now })),
    alerts: alerts.map(presentAlert),
    seq: snapshot.seq,
    serverTime: iso(now),
  };
}
