import { describe, expect, it } from "vitest";

import {
  ageMinutes,
  describeAge,
  freshnessFactor,
  freshnessOf,
} from "../src/domain/freshness.js";
import { NOW, minutesAgo } from "./helpers/domain.js";

describe("ageMinutes", () => {
  it("converts milliseconds to minutes", () => {
    expect(ageMinutes(minutesAgo(90), NOW)).toBe(90);
  });

  it("treats a never-verified pool as infinitely old", () => {
    expect(ageMinutes(null, NOW)).toBe(Infinity);
    expect(ageMinutes(undefined, NOW)).toBe(Infinity);
  });

  it("clamps a future verifiedAt to zero instead of going negative", () => {
    expect(ageMinutes(NOW + 60_000, NOW)).toBe(0);
  });

  it("rejects a non-numeric timestamp", () => {
    expect(() => ageMinutes("yesterday", NOW)).toThrowError(/verifiedAt/);
  });
});

describe("freshnessOf", () => {
  it("is FRESH up to the fresh threshold, inclusive", () => {
    expect(freshnessOf(minutesAgo(0), NOW)).toBe("FRESH");
    expect(freshnessOf(minutesAgo(119), NOW)).toBe("FRESH");
    expect(freshnessOf(minutesAgo(120), NOW)).toBe("FRESH");
  });

  it("is AGING between the two thresholds, inclusive of stale", () => {
    expect(freshnessOf(minutesAgo(121), NOW)).toBe("AGING");
    expect(freshnessOf(minutesAgo(360), NOW)).toBe("AGING");
  });

  it("is STALE after the stale threshold", () => {
    expect(freshnessOf(minutesAgo(361), NOW)).toBe("STALE");
    expect(freshnessOf(minutesAgo(60 * 24 * 7), NOW)).toBe("STALE");
  });

  it("is STALE when the pool was never verified", () => {
    expect(freshnessOf(null, NOW)).toBe("STALE");
  });

  it("honours thresholds from the config it is handed", () => {
    const config = {
      COUNT_FRESH_MIN: 10,
      COUNT_STALE_MIN: 20,
      FRESHNESS_FACTOR: { FRESH: 1, AGING: 0.6, STALE: 0.25 },
    };
    expect(freshnessOf(minutesAgo(9), NOW, config)).toBe("FRESH");
    expect(freshnessOf(minutesAgo(15), NOW, config)).toBe("AGING");
    expect(freshnessOf(minutesAgo(25), NOW, config)).toBe("STALE");
  });
});

describe("freshnessFactor", () => {
  it("maps levels to the ranking factors from AGENT.md §5.2", () => {
    expect(freshnessFactor("FRESH")).toBe(1);
    expect(freshnessFactor("AGING")).toBe(0.6);
    expect(freshnessFactor("STALE")).toBe(0.25);
  });

  it("rejects an unknown level", () => {
    expect(() => freshnessFactor("OLD")).toThrowError(/Unknown freshness/);
  });
});

describe("describeAge", () => {
  it("speaks like the offer card, not like a timestamp", () => {
    expect(describeAge(minutesAgo(0), NOW)).toBe("verified just now");
    expect(describeAge(minutesAgo(12), NOW)).toBe("verified 12 min ago");
    expect(describeAge(minutesAgo(125), NOW)).toBe("verified 2 h 5 min ago");
    expect(describeAge(null, NOW)).toBe("never verified");
  });
});
