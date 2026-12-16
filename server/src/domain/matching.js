import { config as defaultConfig } from "../config.js";
import { DomainError } from "./errors.js";
import { freshnessFactor, freshnessOf } from "./freshness.js";
import { BED_CLASSES, vacantOf } from "./pools.js";

/**
 * Deterministic hospital ranking (AGENT.md §7.2).
 *
 * Pure: the caller supplies the ETA per hospital and the soft-hold counts, so
 * the same inputs always produce the same order. No clocks, no geo maths, no
 * store access.
 *
 * Soft holds are requests in PRE_ACCEPTED for this hospital *and this bed
 * class*; they lower the score and can disqualify a hospital from the strict
 * pass, but they never lock a bed.
 */

const BED_CLASS_SET = new Set(BED_CLASSES);

function softHoldFor(softHeldByHospital, hospitalId) {
  const value = softHeldByHospital?.[hospitalId] ?? 0;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function capabilityScoreFor(hospital, capability, config) {
  if (!capability) return config.CAPABILITY_SCORE.EXACT;
  return hospital.capabilities?.includes(capability)
    ? config.CAPABILITY_SCORE.EXACT
    : config.CAPABILITY_SCORE.GENERAL;
}

function scoreOf({ hospital, pool, capability, etaMin, softHeld, now, config }) {
  const { MATCH_WEIGHTS, ETA_CAP_MIN, BED_SCORE_CAP } = config;
  const flatEta = Number.isFinite(etaMin) ? Math.max(0, etaMin) : ETA_CAP_MIN;
  const etaScore = 1 - Math.min(flatEta, ETA_CAP_MIN) / ETA_CAP_MIN;
  const vacant = vacantOf(pool);
  const bedScore =
    Math.min(Math.max(vacant - softHeld, 0), BED_SCORE_CAP) / BED_SCORE_CAP;
  const level = freshnessOf(pool.verifiedAt, now, config);
  const freshScore = freshnessFactor(level, config);
  const capScore = capabilityScoreFor(hospital, capability, config);

  return {
    score:
      MATCH_WEIGHTS.eta * etaScore +
      MATCH_WEIGHTS.beds * bedScore +
      MATCH_WEIGHTS.freshness * freshScore +
      MATCH_WEIGHTS.capability * capScore,
    etaScore,
    bedScore,
    freshScore,
    capScore,
    freshness: level,
    vacant,
  };
}

const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Ranks hospitals for one request.
 *
 * Returns { candidates, relaxed, reason }.
 *   - candidates: ordered best first, each with its score breakdown
 *   - relaxed: true when the strict pass found nobody and the capability and
 *     soft-hold filters were dropped (general ICU at 0.8 capability score)
 *   - reason: "OK" or "REJECTED_ALL"
 */
export function rank({
  hospitals,
  request,
  now,
  etaByHospital = {},
  softHeldByHospital = {},
  excludedHospitalIds = [],
  config = defaultConfig,
}) {
  if (!Array.isArray(hospitals)) {
    throw new DomainError("INVALID_INPUT", "hospitals must be an array");
  }
  if (!request || !BED_CLASS_SET.has(request.bedClass)) {
    throw new DomainError(
      "INVALID_BED_CLASS",
      `request.bedClass must be one of ${BED_CLASSES.join(", ")}`,
    );
  }
  if (!Number.isFinite(now)) {
    throw new DomainError("INVALID_TIME", "now must be a finite timestamp");
  }

  const excluded = new Set(excludedHospitalIds);
  const capability = request.capability ?? null;
  const poolFor = (hospital) => hospital.pools?.[request.bedClass] ?? null;
  const hasCapability = (hospital) =>
    !capability || Boolean(hospital.capabilities?.includes(capability));

  const usable = hospitals.filter(
    (hospital) => !!hospital?.id && !excluded.has(hospital.id) && poolFor(hospital),
  );

  const strict = usable.filter((hospital) => {
    const softHeld = softHoldFor(softHeldByHospital, hospital.id);
    return hasCapability(hospital) && vacantOf(poolFor(hospital)) - softHeld > 0;
  });

  const relaxedPool = strict.length
    ? []
    : usable.filter((hospital) => vacantOf(poolFor(hospital)) > 0);
  const relaxed = strict.length === 0 && relaxedPool.length > 0;
  const chosen = strict.length ? strict : relaxedPool;

  const candidates = chosen.map((hospital) => {
    const pool = poolFor(hospital);
    const softHeld = softHoldFor(softHeldByHospital, hospital.id);
    const etaMin = etaByHospital[hospital.id];
    const parts = scoreOf({
      hospital,
      pool,
      capability,
      etaMin,
      softHeld,
      now,
      config,
    });
    return {
      hospitalId: hospital.id,
      name: hospital.name ?? hospital.id,
      etaMin: Number.isFinite(etaMin) ? etaMin : null,
      softHeld,
      vacantAfterSoftHold: parts.vacant - softHeld,
      capabilityScore: parts.capScore,
      freshness: parts.freshness,
      score: parts.score,
      parts: {
        eta: parts.etaScore,
        beds: parts.bedScore,
        freshness: parts.freshScore,
        capability: parts.capScore,
      },
      relaxed,
    };
  });

  candidates.sort(
    (a, b) => b.score - a.score || compareIds(a.hospitalId, b.hospitalId),
  );

  return {
    candidates,
    relaxed,
    reason: candidates.length > 0 ? "OK" : "REJECTED_ALL",
  };
}

/** The top hospitals that receive the offer at once (fan-out). */
export function fanoutIds(candidates, config = defaultConfig) {
  return candidates.slice(0, config.OFFER_FANOUT).map((candidate) => candidate.hospitalId);
}

/** The next ranked hospital that has not been offered yet (escalation). */
export function nextUnoffered(candidates, alreadyOfferedIds = []) {
  const offered = new Set(alreadyOfferedIds);
  const next = candidates.find((candidate) => !offered.has(candidate.hospitalId));
  return next ? next.hospitalId : null;
}
