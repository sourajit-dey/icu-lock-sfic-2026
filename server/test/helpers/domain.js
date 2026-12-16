import { makePool } from "../../src/domain/pools.js";

/** Fixed clock: 2026-01-01T09:00:00Z. */
export const NOW = Date.UTC(2026, 0, 1, 9, 0, 0);
export const MINUTE = 60_000;

export const minutesAgo = (minutes) => NOW - minutes * MINUTE;

/** A pool with sensible defaults, overridable per test. */
export function bedPool(overrides = {}) {
  return makePool({
    bedClass: "L2_ICU",
    capacity: 4,
    occupied: 0,
    locked: 0,
    verifiedAt: NOW,
    verifiedBy: "NODAL",
    ...overrides,
  });
}

/** A hospital shaped the way matching.js expects. */
export function hospital(
  id,
  {
    name = id,
    capabilities = [],
    coordinates = { lat: 0, lng: 0 },
    pools = { L2_ICU: bedPool() },
    ...extra
  } = {},
) {
  return { id, name, capabilities, coordinates, pools, ...extra };
}
