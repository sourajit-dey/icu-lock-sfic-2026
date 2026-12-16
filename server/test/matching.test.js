import { describe, expect, it } from "vitest";

import {
  fanoutIds,
  nextUnoffered,
  rank,
} from "../src/domain/matching.js";
import { NOW, bedPool, hospital, minutesAgo } from "./helpers/domain.js";

const request = (overrides = {}) => ({
  bedClass: "L2_ICU",
  capability: "NEURO_CT",
  ...overrides,
});

const rankWith = (hospitals, overrides = {}) =>
  rank({
    hospitals,
    request: request(),
    now: NOW,
    ...overrides,
  });

describe("hard filters", () => {
  it("excludes a hospital without the requested pool class", () => {
    const result = rankWith([
      hospital("h1"),
      hospital("h2", {
        pools: { L3_VENT: bedPool({ bedClass: "L3_VENT" }) },
      }),
    ]);
    expect(result.candidates.map((candidate) => candidate.hospitalId)).toEqual(["h1"]);
  });

  it("excludes hospitals that were already rejected or failed", () => {
    const result = rankWith([hospital("h1"), hospital("h2")], {
      excludedHospitalIds: ["h1"],
    });
    expect(result.candidates.map((candidate) => candidate.hospitalId)).toEqual(["h2"]);
  });

  it("excludes a full hospital and reports REJECTED_ALL when nobody is left", () => {
    const full = hospital("h1", { pools: { L2_ICU: bedPool({ capacity: 2, occupied: 2 }) } });
    const result = rankWith([full]);
    expect(result.candidates).toEqual([]);
    expect(result.reason).toBe("REJECTED_ALL");
  });

  it("requires the requested capability in the strict pass", () => {
    const result = rankWith([
      hospital("neuro", { capabilities: ["NEURO_CT"] }),
      hospital("general"),
    ]);
    expect(result.candidates.map((candidate) => candidate.hospitalId)).toEqual(["neuro"]);
    expect(result.relaxed).toBe(false);
  });
});

describe("the relaxed pass", () => {
  it("falls back to general ICU when no hospital has the capability", () => {
    const result = rankWith([hospital("general")]);
    expect(result.relaxed).toBe(true);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].capabilityScore).toBe(0.8);
  });

  it("still skips a hospital with nothing vacant in the relaxed pass", () => {
    const full = hospital("full", { pools: { L2_ICU: bedPool({ capacity: 2, occupied: 2 }) } });
    const result = rankWith([full]);
    expect(result.relaxed).toBe(false);
    expect(result.candidates).toEqual([]);
  });
});

describe("scoring", () => {
  it("matches the weights in AGENT.md §7.2", () => {
    const result = rankWith([hospital("h1", { capabilities: ["NEURO_CT"] })], {
      etaByHospital: { h1: 90 },
    });
    // 0.45*0.5 + 0.30*1 + 0.15*1 + 0.10*1
    expect(result.candidates[0].score).toBeCloseTo(0.775, 10);
  });

  it("does not reward an ETA beyond the cap", () => {
    const result = rankWith([hospital("h1", { capabilities: ["NEURO_CT"] })], {
      etaByHospital: { h1: 400 },
    });
    expect(result.candidates[0].parts.eta).toBe(0);
    expect(result.candidates[0].score).toBeCloseTo(0.55, 10);
  });

  it("caps the bed score at three vacant beds", () => {
    const hospitalA = hospital("h1", {
      capabilities: ["NEURO_CT"],
      pools: { L2_ICU: bedPool({ capacity: 8 }) },
    });
    const result = rankWith([hospitalA], { etaByHospital: { h1: 10 } });
    expect(result.candidates[0].parts.beds).toBe(1);
  });

  it("lowers the score of a soft-held hospital", () => {
    const result = rankWith(
      [
        hospital("free", { capabilities: ["NEURO_CT"], pools: { L2_ICU: bedPool({ capacity: 3 }) } }),
        hospital("held", { capabilities: ["NEURO_CT"], pools: { L2_ICU: bedPool({ capacity: 3 }) } }),
      ],
      { etaByHospital: { free: 60, held: 60 }, softHeldByHospital: { held: 2 } },
    );
    expect(result.candidates.map((candidate) => candidate.hospitalId)).toEqual(["free", "held"]);
    expect(result.candidates[1].parts.beds).toBeCloseTo(1 / 3, 6);
  });

  it("drops a soft-held hospital from the strict pass when nothing is left over", () => {
    const held = hospital("h1", {
      capabilities: ["NEURO_CT"],
      pools: { L2_ICU: bedPool({ capacity: 2 }) },
    });
    const result = rankWith([held], { softHeldByHospital: { h1: 2 } });
    expect(result.relaxed).toBe(true);
    expect(result.candidates.map((candidate) => candidate.hospitalId)).toEqual(["h1"]);
    expect(result.candidates[0].vacantAfterSoftHold).toBe(0);
  });

  it("lowers the score of a stale count but keeps it eligible", () => {
    const result = rankWith(
      [
        hospital("fresh", { capabilities: ["NEURO_CT"] }),
        hospital("stale", {
          capabilities: ["NEURO_CT"],
          pools: { L2_ICU: bedPool({ verifiedAt: minutesAgo(400) }) },
        }),
      ],
      { etaByHospital: { fresh: 60, stale: 60 } },
    );
    expect(result.candidates.map((candidate) => candidate.hospitalId)).toEqual([
      "fresh",
      "stale",
    ]);
    expect(result.candidates[1].parts.freshness).toBe(0.25);
    expect(result.candidates[1].freshness).toBe("STALE");
  });
});

describe("determinism", () => {
  it("returns the same order for a shuffled input", () => {
    const hospitals = [
      hospital("h3"),
      hospital("h1"),
      hospital("h2"),
      hospital("h4"),
    ];
    const etaByHospital = { h1: 60, h2: 60, h3: 60, h4: 60 };
    const order = (list) =>
      rankWith(list, { etaByHospital }).candidates.map((candidate) => candidate.hospitalId);

    const first = order(hospitals);
    for (let i = 0; i < 5; i += 1) {
      const shuffled = [...hospitals].sort(() => Math.random() - 0.5);
      expect(order(shuffled)).toEqual(first);
    }
  });

  it("breaks a score tie by hospital id", () => {
    const result = rankWith([hospital("hB"), hospital("hA")], {
      etaByHospital: { hA: 60, hB: 60 },
    });
    expect(result.candidates.map((candidate) => candidate.hospitalId)).toEqual(["hA", "hB"]);
  });
});

describe("fan-out and escalation", () => {
  const candidates = Array.from({ length: 5 }, (_, index) => ({
    hospitalId: `h${index + 1}`,
    score: 1 - index / 10,
  }));

  it("offers to the top three at once", () => {
    expect(fanoutIds(candidates)).toEqual(["h1", "h2", "h3"]);
  });

  it("escalates to the next hospital not offered yet", () => {
    expect(nextUnoffered(candidates, ["h1", "h2", "h3"])).toBe("h4");
    expect(nextUnoffered(candidates, ["h1", "h2", "h3", "h4", "h5"])).toBeNull();
  });
});
