import { randomBytes } from "node:crypto";

/**
 * Runs before every test file, before anything imports `config.js`.
 *
 * Test secrets are generated, never committed, and long enough for the guard —
 * so tests exercise the same code path production does. A test that wants an
 * invalid environment calls `parseConfig()` directly with its own object.
 */
process.env.NODE_ENV = "test";
// Tests must be hermetic whatever the local .env says (a presentation .env
// runs with SIMULATOR=true; the suite asserts the off state explicitly).
process.env.SIMULATOR = "false";
process.env.SCENARIO_SPEED = "1";
process.env.JWT_SECRET = randomBytes(48).toString("base64url");
process.env.HMAC_SECRET = randomBytes(48).toString("base64url");
