import { ageMinutes, freshnessOf } from "../domain/freshness.js";
import { vacantOf } from "../domain/pools.js";
import { isFinal } from "../domain/state.js";

/**
 * JSON shapes the clients consume. Internal state is epoch milliseconds;
 * everything a human or a browser sees is ISO or a small derived number.
 *
 * The role decides what is redacted. Admin payloads never contain vitals or
 * photos (AGENT.md §12.2), and a hospital only sees clinical detail while it
 * holds a pending or accepted offer for that request.
 */

const iso = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : null);
const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

export function presentPool(pool, now) {
  const age = ageMinutes(pool.verifiedAt, now);
  return {
    bedClass: pool.bedClass,
    capacity: pool.capacity,
    occupied: pool.occupied,
    locked: pool.locked,
    vacant: vacantOf(pool),
    verifiedAt: iso(pool.verifiedAt),
    verifiedBy: pool.verifiedBy ?? null,
    ageMin: Number.isFinite(age) ? Math.floor(age) : null,
    freshness: freshnessOf(pool.verifiedAt, now),
  };
}

export function presentHospital(hospital, now) {
  const pools = {};
  for (const [bedClass, pool] of Object.entries(hospital.pools ?? {})) {
    pools[bedClass] = presentPool(pool, now);
  }
  return {
    id: hospital.id,
    name: hospital.name ?? hospital.id,
    capabilities: [...(hospital.capabilities ?? [])],
    coordinates: {
      lat: hospital.coordinates?.lat ?? null,
      lng: hospital.coordinates?.lng ?? null,
    },
    sisterHospitalId: hospital.sisterHospitalId ?? null,
    pools,
  };
}

/**
 * The ambulance needs only the name and pin for its map and pass screen; bed
 * counts stay inside the hospital and admin views.
 */
export function presentHospitalBrief(hospital) {
  return {
    id: hospital.id,
    name: hospital.name ?? hospital.id,
    coordinates: {
      lat: hospital.coordinates?.lat ?? null,
      lng: hospital.coordinates?.lng ?? null,
    },
  };
}

export function presentOffer(offer) {
  return {
    hospitalId: offer.hospitalId,
    status: offer.status,
    offeredAt: iso(offer.offeredAt),
    deadlineAt: iso(offer.deadlineAt),
  };
}

export function maySeeClinical(request, { role, hospitalId }) {
  if (role === "AMBULANCE") return true;
  if (role !== "HOSPITAL") return false;
  // Once a request ends, the photo is gone and the vitals are no longer part of
  // any hospital's working view.
  if (isFinal(request.state)) return false;
  if (request.acceptedHospitalId === hospitalId) return true;
  return request.offers.some(
    (offer) =>
      offer.hospitalId === hospitalId &&
      (offer.status === "PENDING" || offer.status === "ACCEPTED"),
  );
}

export function presentRequest(
  request,
  { role = "AMBULANCE", hospitalId = null, now, pass = null } = {},
) {
  if (!request) return null;
  const clinical = maySeeClinical(request, { role, hospitalId });
  const offers =
    role === "HOSPITAL"
      ? request.offers.filter((offer) => offer.hospitalId === hospitalId)
      : request.offers;

  return {
    id: request.id,
    vehicleReg: request.vehicleReg,
    bedClass: request.bedClass,
    capability: request.capability ?? null,
    state: request.state,
    offers: offers.map(presentOffer),
    acceptedHospitalId: request.acceptedHospitalId ?? null,
    excludedHospitalIds: [...(request.excludedHospitalIds ?? [])],
    lockEpoch: request.lockEpoch ?? 0,
    lockExpiresAt: iso(request.lockExpiresAt),
    etaMin: round1(request.etaMin),
    lastPing: request.lastPing
      ? {
          lat: request.lastPing.lat,
          lng: request.lastPing.lng,
          at: iso(request.lastPing.ts),
        }
      : null,
    anomalyFlag: Boolean(request.anomalyFlag),
    keepLockConfirmed: Boolean(request.keepLockConfirmed),
    unverifiedVitals: clinical ? (request.unverifiedVitals ?? null) : null,
    photoRef: clinical ? (request.photoRef ?? null) : null,
    erFullAt: iso(request.erFullAt),
    createdAt: iso(request.createdAt),
    updatedAt: iso(request.updatedAt),
    pass: role === "AMBULANCE" ? (pass ?? null) : null,
  };
}

export function presentAlert(alert) {
  return { ...alert, at: iso(alert.at) };
}
