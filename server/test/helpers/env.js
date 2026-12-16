/**
 * A valid environment for `parseConfig()` tests.
 *
 * The two defaults are distinct, 48 characters, and not in the weak list.
 * Override one key at a time to test a single rule.
 */
const JWT_SECRET = "test-jwt-secret-4f9c2a7e1d8b6c3a5e0f2d9b7a4c1e8f";
const HMAC_SECRET = "test-hmac-secret-8b3e5a1c9d7f2b4e6a0c3d5f8b1e9a2c";

export function validEnv(overrides = {}) {
  return {
    NODE_ENV: "test",
    PORT: "3000",
    JWT_SECRET,
    HMAC_SECRET,
    ...overrides,
  };
}

/** Captures the issues a rejected environment produces. */
export function issuesFor(env, parseConfig) {
  try {
    parseConfig(env);
  } catch (error) {
    if (error?.code === "CONFIG_INVALID") return error.issues;
    throw error;
  }
  throw new Error("Expected parseConfig to reject this environment, but it passed.");
}
