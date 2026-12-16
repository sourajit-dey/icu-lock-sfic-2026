import { describe, expect, it } from "vitest";

import { ConfigError, parseConfig } from "../src/config.js";
import { issuesFor, validEnv } from "./helpers/env.js";

describe("secrets guard", () => {
  it("refuses to start when both secrets are missing", () => {
    const issues = issuesFor({ NODE_ENV: "test" }, parseConfig);
    expect(issues).toContain("JWT_SECRET is required");
    expect(issues).toContain("HMAC_SECRET is required");
  });

  it("refuses a secret shorter than 32 characters", () => {
    const issues = issuesFor(validEnv({ JWT_SECRET: "short-secret" }), parseConfig);
    expect(issues.join("\n")).toMatch(/JWT_SECRET must be at least 32 characters/);
  });

  it("refuses a well-known default even when it is long enough", () => {
    const issues = issuesFor(
      validEnv({ HMAC_SECRET: "changeme".padEnd(40, "-") }),
      parseConfig,
    );
    expect(issues.join("\n")).toMatch(/HMAC_SECRET contains a default-looking phrase/);
  });

  it("refuses a repeated pattern such as 40 'a's", () => {
    const issues = issuesFor(validEnv({ JWT_SECRET: "a".repeat(40) }), parseConfig);
    expect(issues.join("\n")).toMatch(/JWT_SECRET is a repeated pattern/);
  });

  it("refuses identical JWT and HMAC secrets", () => {
    const secret = "a-strong-shared-secret-4f9c2a7e1d8b6c3a5e0f";
    const issues = issuesFor(
      validEnv({ JWT_SECRET: secret, HMAC_SECRET: secret }),
      parseConfig,
    );
    expect(issues).toContain("JWT_SECRET and HMAC_SECRET must be different secrets");
  });

  it("throws a ConfigError with a stable code", () => {
    expect(() => parseConfig({ NODE_ENV: "test" })).toThrow(ConfigError);
    try {
      parseConfig({ NODE_ENV: "test" });
    } catch (error) {
      expect(error.code).toBe("CONFIG_INVALID");
      expect(error.name).toBe("ConfigError");
      expect(error.message).toMatch(/Refusing to start/);
    }
  });
});

describe("valid configuration", () => {
  it("parses defaults and freezes the result", () => {
    const config = parseConfig(validEnv());
    expect(config.PORT).toBe(3000);
    expect(config.LOCK_WINDOW_MIN).toBe(30);
    expect(config.LOCK_BUFFER_MIN).toBe(15);
    expect(config.ETA_CLOSE_MIN).toBe(20);
    expect(config.SIMULATOR).toBe(false);
    expect(config.OCR_MODE).toBe("cached");
    expect(config.GEMINI_MODEL).toBe("gemini-2.5-flash");
    expect(config.OCR_TIMEOUT_MS).toBe(4000);
    expect(config.PHOTO_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(config.PHOTO_TTL_MIN).toBe(60);
    expect(config.SEED_CENTER).toBeNull();
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.MATCH_WEIGHTS)).toBe(true);
  });

  it("reads an explicit Gemini OCR configuration", () => {
    const config = parseConfig(
      validEnv({
        OCR_MODE: "gemini",
        GEMINI_API_KEY: "test-gemini-key",
        GEMINI_MODEL: "gemini-test",
      }),
    );
    expect(config.OCR_MODE).toBe("gemini");
    expect(config.GEMINI_API_KEY).toBe("test-gemini-key");
    expect(config.GEMINI_MODEL).toBe("gemini-test");
  });

  it("refuses Gemini mode without a key", () => {
    const issues = issuesFor(validEnv({ OCR_MODE: "gemini" }), parseConfig);
    expect(issues).toContain("OCR_MODE=gemini requires GEMINI_API_KEY");
  });

  it("refuses the cached OCR fallback in production", () => {
    const issues = issuesFor(
      validEnv({
        NODE_ENV: "production",
        PUBLIC_BASE_URL: "https://icu.example.np",
        OCR_MODE: "cached",
      }),
      parseConfig,
    );
    expect(issues).toContain(
      "OCR_MODE=cached is a test and rehearsal fallback and is refused in production",
    );
  });

  it("keeps the matching weights summing to 1", () => {
    const { MATCH_WEIGHTS } = parseConfig(validEnv());
    const sum = Object.values(MATCH_WEIGHTS).reduce((total, weight) => total + weight, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it("reads numbers and booleans from strings", () => {
    const config = parseConfig(
      validEnv({
        PORT: "8080",
        LOCK_WINDOW_MIN: "45",
        SIMULATOR: "true",
        PROTOTYPE_BANNER: "0",
        AMBULANCE_COUNT: "6",
      }),
    );
    expect(config.PORT).toBe(8080);
    expect(config.LOCK_WINDOW_MIN).toBe(45);
    expect(config.SIMULATOR).toBe(true);
    expect(config.PROTOTYPE_BANNER).toBe(false);
    expect(config.AMBULANCE_COUNT).toBe(6);
  });

  it("uses the port in the default public URL and normalises a set one", () => {
    expect(parseConfig(validEnv({ PORT: "4100" })).PUBLIC_BASE_URL).toBe(
      "http://localhost:4100",
    );
    expect(
      parseConfig(validEnv({ PUBLIC_BASE_URL: "https://icu.example.np/path?x=1" }))
        .PUBLIC_BASE_URL,
    ).toBe("https://icu.example.np");
  });

  it("rejects a non-numeric timer", () => {
    const issues = issuesFor(validEnv({ LOCK_WINDOW_MIN: "soon" }), parseConfig);
    expect(issues.join("\n")).toMatch(/LOCK_WINDOW_MIN must be a number/);
  });

  it("rejects an unknown boolean", () => {
    const issues = issuesFor(validEnv({ SIMULATOR: "maybe" }), parseConfig);
    expect(issues.join("\n")).toMatch(/SIMULATOR must be true or false/);
  });

  it("requires stale threshold above fresh threshold", () => {
    const issues = issuesFor(
      validEnv({ COUNT_FRESH_MIN: "300", COUNT_STALE_MIN: "300" }),
      parseConfig,
    );
    expect(issues).toContain("COUNT_STALE_MIN must be greater than COUNT_FRESH_MIN");
  });

  it("refuses a localhost public URL in production", () => {
    const issues = issuesFor(validEnv({ NODE_ENV: "production" }), parseConfig);
    expect(issues.join("\n")).toMatch(/PUBLIC_BASE_URL must be the public address/);
  });

  it("protects a human pressing Accept under a fast scenario", () => {
    const issues = issuesFor(
      validEnv({ SIMULATOR: "true", SCENARIO_SPEED: "40", ACK_SLA_SEC: "45" }),
      parseConfig,
    );
    expect(issues.join("\n")).toMatch(/set ACK_SLA_SEC to at least 60/);
  });

  it("reports several problems at once instead of only the first", () => {
    const issues = issuesFor(
      { NODE_ENV: "nope", PORT: "99999", COUNT_FRESH_MIN: "0" },
      parseConfig,
    );
    expect(issues.length).toBeGreaterThanOrEqual(4);
  });
});
