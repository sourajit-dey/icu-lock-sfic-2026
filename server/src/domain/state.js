import { config as defaultConfig } from "../config.js";
import { DomainError } from "./errors.js";
import {
  applyPing,
  etaTo,
  insideLockWindow,
  isProgressing,
  lockDeadline,
} from "./eta.js";
import { BED_CLASSES } from "./pools.js";

/**
 * Request state machine (AGENT.md §5.4-§5.6). Every function is pure and
 * idempotent: a repeat of the same transition returns `{changed: false}`.
 *
 * Transitions do not touch pools. They return `effects` the store must apply
 * inside the same transaction:
 *   LOCK_BED          +1 locked at hospitalId; on NO_VACANCY call lockFailed
 *   RELEASE_BED       -1 locked at hospitalId
 *   OCCUPY_BED        gate scan: locked -1, occupied +1
 *   DESTINATION_CHANGING  tell the driver the destination moved
 *   ER_FULL           tell the driver and the sister hospital
 *
 * Effect order matters: apply a LOCK_BED before committing the transition, and
 * discard the transition result if the pool says NO_VACANCY.
 */

export const STATE = Object.freeze({
  CREATED: "CREATED",
  OFFERED: "OFFERED",
  PRE_ACCEPTED: "PRE_ACCEPTED",
  LOCKED: "LOCKED",
  OCCUPIED: "OCCUPIED",
  EXPIRED: "EXPIRED",
  CANCELLED: "CANCELLED",
  DIVERTED: "DIVERTED",
  REJECTED_ALL: "REJECTED_ALL",
});

export const OFFER_STATUS = Object.freeze({
  PENDING: "PENDING",
  ACCEPTED: "ACCEPTED",
  REJECTED: "REJECTED",
  EXPIRED: "EXPIRED",
  CANCELLED: "CANCELLED",
});

const FINAL = new Set([
  STATE.OCCUPIED,
  STATE.EXPIRED,
  STATE.CANCELLED,
  STATE.DIVERTED,
  STATE.REJECTED_ALL,
]);

const ACTIVE = new Set([
  STATE.CREATED,
  STATE.OFFERED,
  STATE.PRE_ACCEPTED,
  STATE.LOCKED,
]);

const BED_CLASS_SET = new Set(BED_CLASSES);

export const isFinal = (state) => FINAL.has(state);
export const isActive = (state) => ACTIVE.has(state);

function requireTime(now) {
  if (!Number.isFinite(now)) {
    throw new DomainError(
      "INVALID_TIME",
      `now must be epoch milliseconds (got ${String(now)})`,
    );
  }
}

function changed(request, effects = [], reason = "OK") {
  return { changed: true, request, effects, reason };
}

function unchanged(request, reason = "NO_CHANGE") {
  return { changed: false, request, effects: [], reason };
}

/**
 * Creates a request in CREATED. Offering is a separate transition because it
 * needs the ranking result.
 */
export function createRequest({
  id,
  vehicleReg,
  bedClass,
  capability = null,
  idempotencyKey = null,
  unverifiedVitals = null,
  now,
}) {
  if (typeof id !== "string" || id.trim() === "") {
    throw new DomainError("INVALID_REQUEST", "id is required");
  }
  if (typeof vehicleReg !== "string" || vehicleReg.trim() === "") {
    throw new DomainError("INVALID_REQUEST", "vehicleReg is required");
  }
  if (!BED_CLASS_SET.has(bedClass)) {
    throw new DomainError(
      "INVALID_BED_CLASS",
      `bedClass must be one of ${BED_CLASSES.join(", ")}`,
    );
  }
  requireTime(now);

  return {
    id,
    vehicleReg: vehicleReg.trim().toUpperCase(),
    bedClass,
    capability,
    state: STATE.CREATED,
    offers: [],
    acceptedHospitalId: null,
    excludedHospitalIds: [],
    lockEpoch: 0,
    lockExpiresAt: null,
    lastPing: null,
    smoothedSpeedKmh: null,
    validPings: 0,
    anomalyFlag: false,
    etaMin: null,
    lastDistanceKm: null,
    insideWindowStreak: 0,
    keepLockConfirmed: false,
    silentPromptAt: null,
    divertSince: null,
    divertPromptAt: null,
    idempotencyKey,
    createdAt: now,
    updatedAt: now,
    unverifiedVitals,
    photoRef: null,
    erFullAt: null,
  };
}

/** CREATED -> OFFERED. The caller passes the fan-out hospitals. */
export function offerRequest(request, { hospitalIds, deadlineAt, now }) {
  if (!Array.isArray(hospitalIds) || hospitalIds.length === 0) {
    throw new DomainError("INVALID_INPUT", "hospitalIds must be a non-empty array");
  }
  if (new Set(hospitalIds).size !== hospitalIds.length) {
    throw new DomainError("INVALID_INPUT", "hospitalIds must be unique");
  }
  requireTime(deadlineAt);
  requireTime(now);
  if (deadlineAt <= now) {
    throw new DomainError("INVALID_INPUT", "deadlineAt must be in the future");
  }

  if (request.state === STATE.OFFERED) {
    const current = request.offers.map((offer) => offer.hospitalId).sort();
    const wanted = [...hospitalIds].sort();
    if (
      current.length === wanted.length &&
      current.every((id, index) => id === wanted[index])
    ) {
      return unchanged(request, "ALREADY_OFFERED");
    }
    return unchanged(request, "INVALID_STATE");
  }
  if (request.state !== STATE.CREATED) return unchanged(request, "INVALID_STATE");

  return changed(
    {
      ...request,
      state: STATE.OFFERED,
      offers: hospitalIds.map((hospitalId) => ({
        hospitalId,
        deadlineAt,
        offeredAt: now,
        status: OFFER_STATUS.PENDING,
      })),
      updatedAt: now,
    },
    [],
    "OFFERED",
  );
}

/** OFFERED -> PRE_ACCEPTED, or straight to LOCKED when the ETA is inside the window. */
export function acceptOffer(
  request,
  { hospitalId, etaMin = null, now, config = defaultConfig, deferLock = false },
) {
  requireTime(now);
  if (isFinal(request.state)) return unchanged(request, "FINAL");
  if (request.state !== STATE.OFFERED) {
    if (
      request.acceptedHospitalId === hospitalId &&
      (request.state === STATE.PRE_ACCEPTED || request.state === STATE.LOCKED)
    ) {
      return unchanged(request, "ALREADY_ACCEPTED");
    }
    return unchanged(request, "NOT_OFFERED");
  }

  const offer = request.offers.find(
    (candidate) =>
      candidate.hospitalId === hospitalId &&
      candidate.status === OFFER_STATUS.PENDING,
  );
  if (!offer) return unchanged(request, "NOT_OFFERED");
  if (Number.isFinite(offer.deadlineAt) && offer.deadlineAt <= now) {
    return unchanged(request, "OFFER_EXPIRED");
  }

  // First accept wins: every other pending offer is withdrawn.
  const offers = request.offers.map((candidate) => {
    if (candidate.hospitalId === hospitalId) {
      return { ...candidate, status: OFFER_STATUS.ACCEPTED };
    }
    return candidate.status === OFFER_STATUS.PENDING
      ? { ...candidate, status: OFFER_STATUS.CANCELLED }
      : candidate;
  });

  const eta = Number.isFinite(etaMin) ? etaMin : request.etaMin;
  const lockNow = !deferLock && insideLockWindow(eta, config);

  const next = {
    ...request,
    offers,
    acceptedHospitalId: hospitalId,
    etaMin: Number.isFinite(eta) ? eta : request.etaMin,
    state: lockNow ? STATE.LOCKED : STATE.PRE_ACCEPTED,
    silentPromptAt: null,
    divertSince: null,
    divertPromptAt: null,
    updatedAt: now,
  };

  if (!lockNow) return changed(next, [], "PRE_ACCEPTED");

  next.lockExpiresAt = lockDeadline(now, eta, config);
  return changed(
    next,
    [{ type: "LOCK_BED", hospitalId, bedClass: request.bedClass }],
    "LOCKED",
  );
}

/**
 * Closes one pending offer and, when it was the last one, ends the request with
 * REJECTED_ALL. Shared by a hospital's explicit rejection and the watchdog's
 * ACK-SLA expiry so both have exactly the same state semantics.
 */
function closeOffer(request, { hospitalId, status, reason, now }) {
  const target = request.offers.find(
    (candidate) =>
      candidate.hospitalId === hospitalId &&
      candidate.status === OFFER_STATUS.PENDING,
  );
  if (!target) return unchanged(request, "NOT_OFFERED");

  const offers = request.offers.map((candidate) =>
    candidate.hospitalId === hospitalId
      ? { ...candidate, status }
      : candidate,
  );
  const stillPending = offers.some(
    (candidate) => candidate.status === OFFER_STATUS.PENDING,
  );
  const next = {
    ...request,
    offers,
    state: stillPending ? STATE.OFFERED : STATE.REJECTED_ALL,
    updatedAt: now,
  };
  return changed(next, [], stillPending ? reason : "REJECTED_ALL");
}

/** OFFERED -> OFFERED (or REJECTED_ALL when nothing is left). */
export function rejectOffer(request, { hospitalId, now }) {
  requireTime(now);
  if (isFinal(request.state)) return unchanged(request, "FINAL");
  if (request.state !== STATE.OFFERED) return unchanged(request, "NOT_OFFERED");

  return closeOffer(request, {
    hospitalId,
    status: OFFER_STATUS.REJECTED,
    reason: "REJECTED",
    now,
  });
}

/** OFFERED -> OFFERED (or REJECTED_ALL) when the ACK SLA runs out. */
export function expireOffer(request, { hospitalId, now }) {
  requireTime(now);
  if (isFinal(request.state)) return unchanged(request, "FINAL");
  if (request.state !== STATE.OFFERED) return unchanged(request, "NOT_OFFERED");

  return closeOffer(request, {
    hospitalId,
    status: OFFER_STATUS.EXPIRED,
    reason: "EXPIRED",
    now,
  });
}

/** OFFERED -> OFFERED after ACK_SLA_SEC, to the next ranked hospital. */
export function escalate(request, { hospitalId, deadlineAt, now }) {
  requireTime(deadlineAt);
  requireTime(now);
  if (request.state !== STATE.OFFERED) return unchanged(request, "INVALID_STATE");
  if (request.offers.some((offer) => offer.hospitalId === hospitalId)) {
    return unchanged(request, "ALREADY_OFFERED");
  }
  if (deadlineAt <= now) {
    throw new DomainError("INVALID_INPUT", "deadlineAt must be in the future");
  }

  return changed(
    {
      ...request,
      offers: [
        ...request.offers,
        {
          hospitalId,
          deadlineAt,
          offeredAt: now,
          status: OFFER_STATUS.PENDING,
        },
      ],
      updatedAt: now,
    },
    [],
    "ESCALATED",
  );
}

/** PRE_ACCEPTED -> LOCKED. The caller must apply LOCK_BED successfully first. */
export function lockBed(request, { now, config = defaultConfig }) {
  requireTime(now);
  if (request.state === STATE.LOCKED) return unchanged(request, "ALREADY_LOCKED");
  if (request.state !== STATE.PRE_ACCEPTED) return unchanged(request, "INVALID_STATE");

  return changed(
    {
      ...request,
      state: STATE.LOCKED,
      lockExpiresAt: lockDeadline(now, request.etaMin, config),
      silentPromptAt: null,
      divertSince: null,
      divertPromptAt: null,
      updatedAt: now,
    },
    [
      {
        type: "LOCK_BED",
        hospitalId: request.acceptedHospitalId,
        bedClass: request.bedClass,
      },
    ],
    "LOCKED",
  );
}

/** PRE_ACCEPTED -> OFFERED when the bed disappeared between accept and lock. */
export function lockFailed(request, { hospitalId, now }) {
  requireTime(now);
  if (request.state !== STATE.PRE_ACCEPTED) {
    return unchanged(request, "INVALID_STATE");
  }

  const excludedHospitalIds = request.excludedHospitalIds.includes(hospitalId)
    ? request.excludedHospitalIds
    : [...request.excludedHospitalIds, hospitalId];

  return changed(
    {
      ...request,
      state: STATE.OFFERED,
      acceptedHospitalId: null,
      excludedHospitalIds,
      offers: [],
      lockExpiresAt: null,
      insideWindowStreak: 0,
      keepLockConfirmed: false,
      silentPromptAt: null,
      divertSince: null,
      divertPromptAt: null,
      updatedAt: now,
    },
    [{ type: "DESTINATION_CHANGING", hospitalId }],
    "LOCK_FAILED",
  );
}

/**
 * ER Full: atomic handoff to the sister hospital. Releasing the old lock and
 * incrementing the epoch happen together, so the old QR pass stops working.
 */
export function erFull(request, { hospitalId, sisterHospitalId, deadlineAt, now }) {
  requireTime(deadlineAt);
  requireTime(now);
  if (request.state !== STATE.PRE_ACCEPTED && request.state !== STATE.LOCKED) {
    return unchanged(request, "INVALID_STATE");
  }
  if (request.acceptedHospitalId !== hospitalId) {
    return unchanged(request, "NOT_ACCEPTED");
  }
  if (sisterHospitalId === hospitalId) {
    throw new DomainError("INVALID_INPUT", "The sister hospital must differ");
  }
  if (deadlineAt <= now) {
    throw new DomainError("INVALID_INPUT", "deadlineAt must be in the future");
  }

  const wasLocked = request.state === STATE.LOCKED;
  const effects = wasLocked
    ? [{ type: "RELEASE_BED", hospitalId, bedClass: request.bedClass }]
    : [];
  effects.push({ type: "ER_FULL", hospitalId, sisterHospitalId });

  const excludedHospitalIds = request.excludedHospitalIds.includes(hospitalId)
    ? request.excludedHospitalIds
    : [...request.excludedHospitalIds, hospitalId];

  return changed(
    {
      ...request,
      state: STATE.OFFERED,
      acceptedHospitalId: null,
      excludedHospitalIds,
      lockEpoch: request.lockEpoch + 1,
      lockExpiresAt: null,
      insideWindowStreak: 0,
      keepLockConfirmed: false,
      silentPromptAt: null,
      divertSince: null,
      divertPromptAt: null,
      offers: [
        {
          hospitalId: sisterHospitalId,
          deadlineAt,
          offeredAt: now,
          status: OFFER_STATUS.PENDING,
        },
      ],
      erFullAt: now,
      updatedAt: now,
    },
    effects,
    "ER_FULL",
  );
}

/** LOCKED -> OCCUPIED at the gate. The pass token is verified before this call. */
export function gateScan(request, { hospitalId, now, lockEpoch = null }) {
  requireTime(now);
  if (request.state === STATE.OCCUPIED) return unchanged(request, "PASS_ALREADY_USED");
  if (request.state !== STATE.LOCKED) return unchanged(request, "NOT_LOCKED");
  if (hospitalId !== request.acceptedHospitalId) {
    return unchanged(request, "PASS_WRONG_HOSPITAL");
  }
  if (lockEpoch !== null && lockEpoch !== request.lockEpoch) {
    return unchanged(request, "PASS_STALE_EPOCH");
  }
  if (
    Number.isFinite(request.lockExpiresAt) &&
    now > request.lockExpiresAt
  ) {
    return unchanged(request, "PASS_EXPIRED");
  }

  return changed(
    {
      ...request,
      state: STATE.OCCUPIED,
      updatedAt: now,
    },
    [
      {
        type: "OCCUPY_BED",
        hospitalId,
        bedClass: request.bedClass,
      },
    ],
    "OCCUPIED",
  );
}

/** LOCKED -> EXPIRED or DIVERTED. Frees the bed. */
export function release(request, { reason = STATE.EXPIRED, now }) {
  requireTime(now);
  if (reason !== STATE.EXPIRED && reason !== STATE.DIVERTED) {
    throw new DomainError(
      "INVALID_REASON",
      "release reason must be EXPIRED or DIVERTED",
    );
  }
  if (request.state !== STATE.LOCKED) return unchanged(request, "NOT_LOCKED");

  return changed(
    { ...request, state: reason, updatedAt: now },
    [
      {
        type: "RELEASE_BED",
        hospitalId: request.acceptedHospitalId,
        bedClass: request.bedClass,
      },
    ],
    "RELEASED",
  );
}

/** Any non-final state -> CANCELLED. */
export function cancel(request, { now }) {
  requireTime(now);
  if (isFinal(request.state)) return unchanged(request, "FINAL");

  const effects =
    request.state === STATE.LOCKED
      ? [
          {
            type: "RELEASE_BED",
            hospitalId: request.acceptedHospitalId,
            bedClass: request.bedClass,
          },
        ]
      : [];

  return changed(
    {
      ...request,
      state: STATE.CANCELLED,
      offers: request.offers.map((offer) =>
        offer.status === OFFER_STATUS.PENDING
          ? { ...offer, status: OFFER_STATUS.CANCELLED }
          : offer,
      ),
      updatedAt: now,
    },
    effects,
    "CANCELLED",
  );
}

/**
 * CREATED -> REJECTED_ALL when no hospital qualifies at all, or OFFERED ->
 * REJECTED_ALL when re-offering has nowhere left to go. The driver sees the
 * "nearest ED or call 108" screen (AGENT.md §5.4, §16.1).
 */
export function giveUp(request, { now }) {
  requireTime(now);
  if (isFinal(request.state)) return unchanged(request, "FINAL");
  if (request.state !== STATE.CREATED && request.state !== STATE.OFFERED) {
    return unchanged(request, "INVALID_STATE");
  }

  return changed(
    {
      ...request,
      state: STATE.REJECTED_ALL,
      offers: request.offers.map((offer) =>
        offer.status === OFFER_STATUS.PENDING
          ? { ...offer, status: OFFER_STATUS.CANCELLED }
          : offer,
      ),
      updatedAt: now,
    },
    [],
    "REJECTED_ALL",
  );
}

/**
 * Records a GPS ping and, when a destination is known, refreshes the ETA.
 *
 * Lock hysteresis: while PRE_ACCEPTED, two consecutive pings with a smoothed
 * ETA inside LOCK_WINDOW_MIN lock the bed. One noisy ping does not.
 * While LOCKED, progress extends the lock; drifting away never unlocks.
 */
export function recordPing(
  request,
  ping,
  { hospital = null, now = ping?.ts, config = defaultConfig } = {},
) {
  if (isFinal(request.state)) return unchanged(request, "FINAL");

  const tracking = {
    lastPing: request.lastPing,
    smoothedSpeedKmh: request.smoothedSpeedKmh,
    validPings: request.validPings,
    anomalyFlag: request.anomalyFlag,
  };

  const applied = applyPing(tracking, ping, config);

  if (!applied.accepted) {
    if (applied.tracking.anomalyFlag !== request.anomalyFlag) {
      return changed(
        { ...request, anomalyFlag: true },
        [],
        applied.reason,
      );
    }
    return unchanged(request, applied.reason);
  }

  let next = {
    ...request,
    ...applied.tracking,
    silentPromptAt: null,
    updatedAt: now,
  };
  if (!hospital) return changed(next, [], "TRACKED");

  const estimate = etaTo(hospital, applied.tracking, config);
  next.etaMin = estimate.etaMin;
  next.lastDistanceKm = estimate.distanceKm;

  const inside = insideLockWindow(estimate.etaMin, config);
  next.insideWindowStreak = inside ? request.insideWindowStreak + 1 : 0;

  if (request.state === STATE.LOCKED) {
    if (isProgressing(request.lastDistanceKm, estimate.distanceKm)) {
      const deadline = lockDeadline(now, estimate.etaMin, config);
      next.lockExpiresAt = Math.max(request.lockExpiresAt ?? 0, deadline);
      next.divertSince = null;
      next.divertPromptAt = null;
    } else if (
      Number.isFinite(request.lastDistanceKm) &&
      estimate.distanceKm > request.lastDistanceKm + 0.01
    ) {
      // Moving away starts the DIVERT clock on the first such ping. One noisy
      // point is not enough: the watchdog waits for DIVERT_MIN to pass.
      if (request.divertSince === null || request.divertSince === undefined) {
        next.divertSince = now;
        next.divertPromptAt = null;
      }
    } else if (!request.simulateExpiry) {
      // Stopped or crawling in heavy traffic without diverting: extend the lock
      // lifetime while live pings continue so the Gate QR pass never expires.
      const deadline = lockDeadline(now, estimate.etaMin, config);
      next.lockExpiresAt = Math.max(request.lockExpiresAt ?? 0, deadline);
      next.divertSince = null;
      next.divertPromptAt = null;
    }
    return changed(next, [], "TRACKED");
  }

  next.divertSince = null;
  next.divertPromptAt = null;

  if (
    request.state === STATE.PRE_ACCEPTED &&
    next.insideWindowStreak >= config.LOCK_HYSTERESIS_PINGS
  ) {
    next = {
      ...next,
      state: STATE.LOCKED,
      lockExpiresAt: lockDeadline(now, estimate.etaMin, config),
    };
    return changed(
      next,
      [
        {
          type: "LOCK_BED",
          hospitalId: request.acceptedHospitalId,
          bedClass: request.bedClass,
        },
      ],
      "LOCKED",
    );
  }

  return changed(next, [], "TRACKED");
}
