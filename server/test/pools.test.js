import { describe, expect, it } from "vitest";

import {
  admitHeld,
  freeBed,
  holdBed,
  makePool,
  nurseFree,
  releaseHold,
  setCounts,
  takeBed,
  vacantOf,
  verify,
} from "../src/domain/pools.js";
import { NOW, bedPool } from "./helpers/domain.js";

describe("derived vacant", () => {
  it("is capacity minus occupied minus locked", () => {
    const pool = bedPool({ capacity: 10, occupied: 3, locked: 2 });
    expect(vacantOf(pool)).toBe(5);
  });

  it("is never stored on the pool", () => {
    expect(bedPool()).not.toHaveProperty("vacant");
  });
});

describe("pool invariants", () => {
  it("refuses occupied + locked above capacity", () => {
    expect(() => bedPool({ capacity: 4, occupied: 3, locked: 2 })).toThrowError(
      /exceeds capacity/,
    );
  });

  it("refuses negative counts", () => {
    expect(() => bedPool({ occupied: -1 })).toThrowError(/non-negative/);
  });

  it("refuses an unknown bed class", () => {
    expect(() => bedPool({ bedClass: "GENERAL_WARD" })).toThrowError(/bedClass/);
  });

  it("refuses an unknown verifier", () => {
    expect(() => bedPool({ verifiedBy: "ADMIN" })).toThrowError(/verifiedBy/);
  });
});

describe("human actions reset freshness", () => {
  it("verify confirms the numbers without changing them", () => {
    const pool = bedPool({ occupied: 2 });
    const next = verify(pool, { at: NOW - 1_000 });
    expect(vacantOf(next)).toBe(vacantOf(pool));
    expect(next.verifiedAt).toBe(NOW - 1_000);
    expect(next.verifiedBy).toBe("NODAL");
  });

  it("frees a bed and marks the count verified", () => {
    const pool = bedPool({ occupied: 2, verifiedAt: NOW - 60 * 60_000 });
    const next = freeBed(pool, { at: NOW });
    expect(next.occupied).toBe(1);
    expect(next.verifiedAt).toBe(NOW);
  });

  it("never frees below zero occupied", () => {
    const next = freeBed(bedPool({ occupied: 0 }), { at: NOW });
    expect(next.occupied).toBe(0);
    expect(next.verifiedAt).toBe(NOW);
  });

  it("marks a nurse action as NURSE, not NODAL", () => {
    const next = nurseFree(bedPool({ occupied: 1 }), { at: NOW });
    expect(next.occupied).toBe(0);
    expect(next.verifiedBy).toBe("NURSE");
  });

  it("refuses a walk-in when nothing is vacant", () => {
    const full = bedPool({ capacity: 2, occupied: 2 });
    expect(() => takeBed(full, { at: NOW })).toThrowError(/No vacant bed/);
  });

  it("accepts a walk-in when a bed is free", () => {
    const next = takeBed(bedPool({ occupied: 1 }), { at: NOW });
    expect(next.occupied).toBe(2);
  });

  it("sets counts exactly", () => {
    const next = setCounts(
      bedPool({ capacity: 6, occupied: 1 }),
      { capacity: 10, occupied: 4 },
      { at: NOW },
    );
    expect(next.capacity).toBe(10);
    expect(next.occupied).toBe(4);
  });

  it("refuses a capacity below the locked beds", () => {
    const pool = bedPool({ capacity: 6, occupied: 2, locked: 3 });
    expect(() =>
      setCounts(pool, { capacity: 2, occupied: 0 }, { at: NOW }),
    ).toThrowError(/cannot hold 3 locked/);
    try {
      setCounts(pool, { capacity: 2, occupied: 0 }, { at: NOW });
    } catch (error) {
      expect(error.code).toBe("COUNT_BELOW_LOCKED");
    }
  });
});

describe("system actions never reset freshness (AGENT.md §6)", () => {
  const verifiedLongAgo = NOW - 90 * 60_000;

  it("holdBed adds a lock but leaves verifiedAt untouched", () => {
    const pool = bedPool({ occupied: 1, verifiedAt: verifiedLongAgo });
    const next = holdBed(pool);
    expect(next.locked).toBe(1);
    expect(next.verifiedAt).toBe(verifiedLongAgo);
  });

  it("holdBed refuses when nothing is vacant", () => {
    const full = bedPool({ capacity: 2, occupied: 2 });
    expect(() => holdBed(full)).toThrowError(/No vacant bed/);
  });

  it("releaseHold frees the lock and keeps freshness", () => {
    const pool = bedPool({ locked: 1, verifiedAt: verifiedLongAgo });
    const next = releaseHold(pool);
    expect(next.locked).toBe(0);
    expect(next.verifiedAt).toBe(verifiedLongAgo);
  });

  it("releaseHold refuses when no bed is held", () => {
    expect(() => releaseHold(bedPool())).toThrowError(/no lock/i);
  });

  it("admitHeld moves a lock into occupied and keeps freshness", () => {
    const pool = bedPool({ capacity: 4, occupied: 1, locked: 1, verifiedAt: verifiedLongAgo });
    const next = admitHeld(pool);
    expect(next.locked).toBe(0);
    expect(next.occupied).toBe(2);
    expect(next.verifiedAt).toBe(verifiedLongAgo);
  });

  it("admitHeld without a lock is an error, not a silent no-op", () => {
    expect(() => admitHeld(bedPool())).toThrowError(/no held bed/i);
  });
});

describe("purity", () => {
  it("never mutates the pool it was given", () => {
    const pool = bedPool({ occupied: 2 });
    const snapshot = JSON.parse(JSON.stringify(pool));
    freeBed(pool, { at: NOW });
    holdBed(pool);
    verify(pool, { at: NOW });
    expect(pool).toEqual(snapshot);
  });
});
