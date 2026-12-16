import { config as defaultConfig } from "../config.js";
import { DomainError, invalidTime } from "./errors.js";

/**
 * Count freshness (AGENT.md §5.2). Derived, never stored.
 *
 * A pool that was never verified is STALE: the system does not know the number,
 * and pretending otherwise is the failure mode this whole product exists to fix.
 */

export const FRESHNESS = Object.freeze({
  FRESH: "FRESH",
  AGING: "AGING",
  STALE: "STALE",
});

const LEVELS = new Set(Object.values(FRESHNESS));

export function ageMinutes(verifiedAt, now) {
  if (!Number.isFinite(now)) throw invalidTime(now);
  if (verifiedAt === null || verifiedAt === undefined) return Infinity;
  if (!Number.isFinite(verifiedAt)) {
    throw new DomainError(
      "INVALID_TIME",
      `verifiedAt must be epoch milliseconds or null (got ${String(verifiedAt)})`,
    );
  }
  // A clock skew that puts verification in the future reads as "just now".
  return Math.max(0, (now - verifiedAt) / 60_000);
}

export function freshnessOf(verifiedAt, now, config = defaultConfig) {
  const age = ageMinutes(verifiedAt, now);
  if (age <= config.COUNT_FRESH_MIN) return FRESHNESS.FRESH;
  if (age <= config.COUNT_STALE_MIN) return FRESHNESS.AGING;
  return FRESHNESS.STALE;
}

export function freshnessFactor(level, config = defaultConfig) {
  if (!LEVELS.has(level)) {
    throw new DomainError(
      "INVALID_FRESHNESS",
      `Unknown freshness level "${level}"`,
    );
  }
  return config.FRESHNESS_FACTOR[level];
}

/** Short human phrase for the offer card: "verified 12 min ago". */
export function describeAge(verifiedAt, now) {
  const age = ageMinutes(verifiedAt, now);
  if (!Number.isFinite(age)) return "never verified";
  const whole = Math.floor(age);
  if (whole < 1) return "verified just now";
  if (whole < 60) return `verified ${whole} min ago`;
  const hours = Math.floor(whole / 60);
  const minutes = whole % 60;
  return minutes === 0
    ? `verified ${hours} h ago`
    : `verified ${hours} h ${minutes} min ago`;
}
