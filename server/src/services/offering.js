import { config as defaultConfig } from "../config.js";
import { etaTo } from "../domain/eta.js";
import { fanoutIds, rank } from "../domain/matching.js";
import { STATE, escalate, giveUp, offerRequest } from "../domain/state.js";

/**
 * Turns a request plus the current state into a ranked list and the offers that
 * follow from it. Sits between the pure domain (`rank`, transitions) and the
 * store (which supplies hospitals, requests and soft holds).
 *
 * All functions are synchronous and take an explicit `now`, so the route wraps
 * the whole thing in one `store.transact` and nothing can change underneath it.
 */

/** ETA per hospital from the request's last known position, if any. */
export function etaByHospital(request, hospitals, config = defaultConfig) {
  const tracking = {
    lastPing: request.lastPing,
    smoothedSpeedKmh: request.smoothedSpeedKmh,
    validPings: request.validPings,
    anomalyFlag: request.anomalyFlag,
  };
  const byHospital = {};
  for (const hospital of hospitals) {
    const estimate = etaTo(hospital, tracking, config);
    if (estimate) byHospital[hospital.id] = estimate.etaMin;
  }
  return byHospital;
}

/** Soft holds for one bed class, derived from requests (never stored). */
export function softHoldsFrom(requests, bedClass) {
  const counts = {};
  for (const request of requests) {
    if (
      request.state === STATE.PRE_ACCEPTED &&
      request.bedClass === bedClass &&
      request.acceptedHospitalId
    ) {
      counts[request.acceptedHospitalId] =
        (counts[request.acceptedHospitalId] ?? 0) + 1;
    }
  }
  return counts;
}

export function rankRequest({
  request,
  hospitals,
  requests = [],
  now,
  config = defaultConfig,
}) {
  return rank({
    hospitals,
    request,
    now,
    etaByHospital: etaByHospital(request, hospitals, config),
    softHeldByHospital: softHoldsFrom(requests, request.bedClass),
    excludedHospitalIds: request.excludedHospitalIds,
    config,
  });
}

/** CREATED -> OFFERED to the fan-out set, or straight to REJECTED_ALL. */
export function offerTopCandidates(request, candidates, now, config = defaultConfig) {
  const hospitalIds = fanoutIds(candidates, config);
  if (hospitalIds.length === 0) {
    return { request: giveUp(request, { now }).request, offeredIds: [] };
  }
  const deadlineAt = now + config.ACK_SLA_SEC * 1000;
  return {
    request: offerRequest(request, { hospitalIds, deadlineAt, now }).request,
    offeredIds: hospitalIds,
  };
}

/**
 * Adds up to `limit` candidates that were never offered. Used after a lock
 * failure (a fresh fan-out) and after a rejection (one replacement, so the
 * drive never sees an empty board). Gives up when nothing is left.
 */
export function offerNextCandidates(
  request,
  candidates,
  now,
  { limit = 1, config = defaultConfig, giveUpWhenEmpty = true } = {},
) {
  if (request.state !== STATE.OFFERED) {
    return { request, escalatedIds: [] };
  }
  const alreadyOffered = new Set(request.offers.map((offer) => offer.hospitalId));
  const escalatedIds = candidates
    .map((candidate) => candidate.hospitalId)
    .filter((hospitalId) => !alreadyOffered.has(hospitalId))
    .slice(0, Math.max(0, limit));

  const deadlineAt = now + config.ACK_SLA_SEC * 1000;
  let next = request;
  for (const hospitalId of escalatedIds) {
    next = escalate(next, { hospitalId, deadlineAt, now }).request;
  }
  if (escalatedIds.length === 0 && giveUpWhenEmpty) {
    next = giveUp(next, { now }).request;
  }
  return { request: next, escalatedIds };
}
