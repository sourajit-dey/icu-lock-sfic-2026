import { DomainError } from "./errors.js";

/**
 * Bed pools (AGENT.md §5.1) and the bed-count workflow (AGENT.md §6).
 *
 * `vacant` is always calculated. Every function is pure: it receives a pool,
 * returns a new pool, and throws a coded DomainError instead of corrupting one.
 * A machine change (lock, release, gate scan) never touches `verifiedAt` —
 * only a human verification does.
 */

export const BED_CLASSES = Object.freeze(["L3_VENT", "L2_ICU", "SISTER_QUOTA"]);

export const VERIFIED_BY = Object.freeze({ NODAL: "NODAL", NURSE: "NURSE" });

/** Fixed audit reason codes (AGENT.md §6, §14). */
export const POOL_REASONS = Object.freeze({
  VERIFY: "NODAL_VERIFY",
  NODAL_ADJUST: "NODAL_ADJUST",
  NODAL_SET: "NODAL_SET",
  NURSE_FREE: "NURSE_FREE",
  LOCK: "LOCK",
  RELEASE: "RELEASE",
  GATE_OCCUPY: "GATE_OCCUPY",
});

const BED_CLASS_SET = new Set(BED_CLASSES);
const VERIFIED_BY_SET = new Set(Object.values(VERIFIED_BY));

function requireInteger(value, field) {
  if (!Number.isInteger(value) || value < 0) {
    throw new DomainError(
      "INVALID_POOL",
      `${field} must be a non-negative integer (got ${String(value)})`,
    );
  }
}

/** Throws POOL_INVARIANT or INVALID_POOL. Called after every change. */
export function assertPool(pool) {
  if (!pool || typeof pool !== "object") {
    throw new DomainError("INVALID_POOL", "A pool must be an object");
  }
  if (!BED_CLASS_SET.has(pool.bedClass)) {
    throw new DomainError(
      "INVALID_POOL",
      `bedClass must be one of ${BED_CLASSES.join(", ")} (got "${pool.bedClass}")`,
    );
  }
  requireInteger(pool.capacity, "capacity");
  requireInteger(pool.occupied, "occupied");
  requireInteger(pool.locked, "locked");
  if (
    pool.verifiedBy !== null &&
    pool.verifiedBy !== undefined &&
    !VERIFIED_BY_SET.has(pool.verifiedBy)
  ) {
    throw new DomainError(
      "INVALID_POOL",
      `verifiedBy must be NODAL, NURSE or null (got "${pool.verifiedBy}")`,
    );
  }
  if (pool.occupied + pool.locked > pool.capacity) {
    throw new DomainError(
      "POOL_INVARIANT",
      `occupied (${pool.occupied}) + locked (${pool.locked}) exceeds capacity (${pool.capacity})`,
    );
  }
  return pool;
}

/** vacant = capacity - occupied - locked. Never stored. */
export function vacantOf(pool) {
  return pool.capacity - pool.occupied - pool.locked;
}

export function makePool({
  bedClass,
  capacity,
  occupied = 0,
  locked = 0,
  verifiedAt = null,
  verifiedBy = null,
}) {
  return assertPool({
    bedClass,
    capacity,
    occupied,
    locked,
    verifiedAt,
    verifiedBy,
  });
}

function finish(next) {
  return assertPool(next);
}

function requireHuman(by, { allowNurse = true } = {}) {
  if (by === VERIFIED_BY.NODAL) return by;
  if (by === VERIFIED_BY.NURSE && allowNurse) return by;
  throw new DomainError("INVALID_ACTOR", `Unexpected verifier "${by}"`);
}

function humanTouch(pool, at, by) {
  if (!Number.isFinite(at)) {
    throw new DomainError("INVALID_TIME", "Verification needs a finite timestamp");
  }
  return { ...pool, verifiedAt: at, verifiedBy: by };
}

/* --------------------------------------------------------------------------
   Human actions. These reset freshness.
   -------------------------------------------------------------------------- */

/** Nodal officer confirms the current numbers. No count change. */
export function verify(pool, { at, by = VERIFIED_BY.NODAL }) {
  return finish(humanTouch(pool, at, requireHuman(by)));
}

/** A patient was discharged / a bed opened. occupied - 1, never below zero. */
export function freeBed(pool, { at, by = VERIFIED_BY.NODAL }) {
  const actor = requireHuman(by);
  const next = { ...pool, occupied: Math.max(0, pool.occupied - 1) };
  return finish(humanTouch(next, at, actor));
}

/** A walk-in took a bed. Refused when nothing is vacant. */
export function takeBed(pool, { at, by = VERIFIED_BY.NODAL }) {
  if (vacantOf(pool) <= 0) {
    throw new DomainError("NO_VACANCY", "No vacant bed to take");
  }
  const next = { ...pool, occupied: pool.occupied + 1 };
  return finish(humanTouch(next, at, requireHuman(by)));
}

/** Nurse "+1 Free" via a one-time action token. */
export function nurseFree(pool, { at }) {
  return freeBed(pool, { at, by: VERIFIED_BY.NURSE });
}

/** Set capacity and occupied exactly. Cannot go below the locked beds. */
export function setCounts(pool, { capacity, occupied }, { at, by = VERIFIED_BY.NODAL }) {
  requireInteger(capacity, "capacity");
  requireInteger(occupied, "occupied");
  if (occupied + pool.locked > capacity) {
    throw new DomainError(
      "COUNT_BELOW_LOCKED",
      `capacity ${capacity} cannot hold ${pool.locked} locked and ${occupied} occupied beds`,
    );
  }
  const next = { ...pool, capacity, occupied };
  return finish(humanTouch(next, at, requireHuman(by)));
}

/* --------------------------------------------------------------------------
   System actions. These never reset verifiedAt (AGENT.md §6, §19).
   -------------------------------------------------------------------------- */

/** Locked + 1. The caller has already checked this is the bed being offered. */
export function holdBed(pool) {
  if (vacantOf(pool) <= 0) {
    throw new DomainError("NO_VACANCY", "No vacant bed to lock");
  }
  return finish({ ...pool, locked: pool.locked + 1 });
}

/** Release a lock without admitting anyone. */
export function releaseHold(pool) {
  if (pool.locked <= 0) {
    throw new DomainError("NO_LOCK", "There is no lock to release");
  }
  return finish({ ...pool, locked: pool.locked - 1 });
}

/** Gate scan: the held bed becomes occupied. */
export function admitHeld(pool) {
  if (pool.locked <= 0) {
    throw new DomainError("NO_LOCK", "There is no held bed to admit");
  }
  return finish({ ...pool, locked: pool.locked - 1, occupied: pool.occupied + 1 });
}
