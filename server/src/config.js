/**
 * Every constant in the system lives here (AGENT.md §0 rule 3).
 *
 * Nothing in this file touches the network, the clock or the filesystem.
 * `parseConfig(env)` is a pure function so the secrets guard can be tested
 * without spawning a process, and `config` is the frozen singleton the server
 * imports at boot. If the environment is unsafe, importing this module throws
 * and the server never starts.
 */

export class ConfigError extends Error {
  constructor(issues) {
    super(
      `Refusing to start - ${issues.length} configuration ` +
        `problem${issues.length === 1 ? "" : "s"}:\n` +
        issues.map((issue) => `  - ${issue}`).join("\n"),
    );
    this.name = "ConfigError";
    this.code = "CONFIG_INVALID";
    this.issues = issues;
  }
}

/* --------------------------------------------------------------------------
   Secrets guard
   -------------------------------------------------------------------------- */

const MIN_SECRET_LENGTH = 32;

/**
 * Values that look like secrets but are not. A judge, a reviewer or a bot will
 * find these in a public repository, so the server refuses to boot on them.
 */
const WEAK_SECRETS = new Set([
  "secret",
  "secrets",
  "secretkey",
  "secret-key",
  "password",
  "passw0rd",
  "changeme",
  "change-me",
  "changeit",
  "default",
  "dev",
  "development",
  "test",
  "testing",
  "example",
  "sample",
  "jwt",
  "hmac",
  "jwt_secret",
  "jwt-secret",
  "jwtsecret",
  "hmac_secret",
  "hmac-secret",
  "hmacsecret",
  "yoursecret",
  "your-secret",
  "your_secret",
  "supersecret",
  "super-secret",
  "abc123",
  "123456",
  "1234567890",
  "letmein",
  "token",
  "apikey",
  "api-key",
  "s3cr3t",
]);

/**
 * Phrases that make a secret guessable no matter how long it is. A generated
 * base64url value will not contain these.
 */
const WEAK_FRAGMENTS = [
  "changeme",
  "change-me",
  "changethis",
  "password",
  "passw0rd",
  "letmein",
  "supersecret",
  "super-secret",
  "your-secret",
  "your_secret",
  "yoursecret",
  "development-secret",
  "example-secret",
  "sample-secret",
];

function checkSecret(name, value, issues) {
  if (!value) {
    issues.push(`${name} is required`);
    return;
  }
  if (value.length < MIN_SECRET_LENGTH) {
    issues.push(
      `${name} must be at least ${MIN_SECRET_LENGTH} characters ` +
        `(got ${value.length})`,
    );
  }
  if (WEAK_SECRETS.has(value.toLowerCase())) {
    issues.push(`${name} is a well-known default value`);
  }
  const lower = value.toLowerCase();
  if (WEAK_FRAGMENTS.some((fragment) => lower.includes(fragment))) {
    issues.push(`${name} contains a default-looking phrase`);
  }
  if (/^(.{1,3})\1+$/.test(value)) {
    issues.push(`${name} is a repeated pattern, not a random value`);
  }
}

/* --------------------------------------------------------------------------
   Small typed readers. Each records a readable issue instead of throwing, so
   every problem is reported at once.
   -------------------------------------------------------------------------- */

function readText(env, issues, key, fallback = "") {
  const raw = env[key];
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  return trimmed === "" ? fallback : trimmed;
}

function readNumber(
  env,
  issues,
  key,
  fallback,
  { min = -Infinity, max = Infinity, integer = false } = {},
) {
  const raw = env[key];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const value = Number(String(raw).trim());
  if (!Number.isFinite(value)) {
    issues.push(`${key} must be a number (got "${raw}")`);
    return fallback;
  }
  if (integer && !Number.isInteger(value)) {
    issues.push(`${key} must be a whole number (got "${raw}")`);
    return fallback;
  }
  if (value < min || value > max) {
    issues.push(`${key} must be between ${min} and ${max} (got ${value})`);
    return fallback;
  }
  return value;
}

const TRUE_WORDS = new Set(["true", "1", "yes", "on"]);
const FALSE_WORDS = new Set(["false", "0", "no", "off"]);

function readBoolean(env, issues, key, fallback) {
  const raw = env[key];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const word = String(raw).trim().toLowerCase();
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  issues.push(`${key} must be true or false (got "${raw}")`);
  return fallback;
}

function readEnum(env, issues, key, allowed, fallback) {
  const value = readText(env, issues, key, fallback);
  if (!allowed.includes(value)) {
    issues.push(`${key} must be one of ${allowed.join(", ")} (got "${value}")`);
    return fallback;
  }
  return value;
}

function readUrl(env, issues, key, fallback) {
  const value = readText(env, issues, key, fallback);
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      issues.push(`${key} must start with http:// or https:// (got "${value}")`);
      return fallback;
    }
    return url.origin;
  } catch {
    issues.push(`${key} must be a valid URL (got "${value}")`);
    return fallback;
  }
}

/* --------------------------------------------------------------------------
   The parser
   -------------------------------------------------------------------------- */

const NODE_ENVS = ["development", "test", "production"];
const OCR_MODES = ["gemini", "cached"];

export function parseConfig(env = process.env) {
  const issues = [];

  /* --- runtime --------------------------------------------------------- */
  const NODE_ENV = readEnum(env, issues, "NODE_ENV", NODE_ENVS, "development");
  const PORT = readNumber(env, issues, "PORT", 3000, { min: 1, max: 65535, integer: true });
  const PUBLIC_BASE_URL = readUrl(env, issues, "PUBLIC_BASE_URL", `http://localhost:${PORT}`);
  const PROTOTYPE_BANNER = readBoolean(env, issues, "PROTOTYPE_BANNER", true);

  /* --- secrets ---------------------------------------------------------- */
  const JWT_SECRET = readText(env, issues, "JWT_SECRET");
  const HMAC_SECRET = readText(env, issues, "HMAC_SECRET");
  checkSecret("JWT_SECRET", JWT_SECRET, issues);
  checkSecret("HMAC_SECRET", HMAC_SECRET, issues);
  if (JWT_SECRET && HMAC_SECRET && JWT_SECRET === HMAC_SECRET) {
    issues.push("JWT_SECRET and HMAC_SECRET must be different secrets");
  }
  const JWT_TTL_MIN = readNumber(env, issues, "JWT_TTL_MIN", 90, { min: 1, max: 720, integer: true });

  /* --- OCR -------------------------------------------------------------- */
  const OCR_MODE = readEnum(env, issues, "OCR_MODE", OCR_MODES, readText(env, issues, "GEMINI_API_KEY") ? "gemini" : "cached");
  const GEMINI_API_KEY = readText(env, issues, "GEMINI_API_KEY") || null;
  const GEMINI_MODEL = readText(env, issues, "GEMINI_MODEL", "gemini-2.5-flash");

  /* --- seeding ---------------------------------------------------------- */
  const SEED_CENTER_LAT = readNumber(env, issues, "SEED_CENTER_LAT", NaN, { min: -90, max: 90 });
  const SEED_CENTER_LNG = readNumber(env, issues, "SEED_CENTER_LNG", NaN, { min: -180, max: 180 });
  const hasLat = Number.isFinite(SEED_CENTER_LAT);
  const hasLng = Number.isFinite(SEED_CENTER_LNG);
  if (hasLat !== hasLng) {
    issues.push("SEED_CENTER_LAT and SEED_CENTER_LNG must be set together");
  }
  const AMBULANCE_COUNT = readNumber(env, issues, "AMBULANCE_COUNT", 4, { min: 1, max: 50, integer: true });

  /* --- timers (real seconds unless named otherwise) --------------------- */
  const ACK_SLA_SEC = readNumber(env, issues, "ACK_SLA_SEC", 45, { min: 5, max: 600, integer: true });
  const LOCK_WINDOW_MIN = readNumber(env, issues, "LOCK_WINDOW_MIN", 30, { min: 1, max: 180, integer: true });
  const LOCK_BUFFER_MIN = readNumber(env, issues, "LOCK_BUFFER_MIN", 15, { min: 0, max: 120, integer: true });
  const PING_SEC = readNumber(env, issues, "PING_SEC", 15, { min: 1, max: 300, integer: true });
  const SILENT_MIN = readNumber(env, issues, "SILENT_MIN", 3, { min: 1, max: 60, integer: true });
  const RELEASE_MIN = readNumber(env, issues, "RELEASE_MIN", 10, { min: 1, max: 120, integer: true });
  const DIVERT_MIN = readNumber(env, issues, "DIVERT_MIN", 5, { min: 1, max: 60, integer: true });
  const ETA_CLOSE_MIN = readNumber(env, issues, "ETA_CLOSE_MIN", 20, { min: 0, max: 120, integer: true });
  const JUMP_KMH = readNumber(env, issues, "JUMP_KMH", 200, { min: 50, max: 1000, integer: true });
  const WATCHDOG_TICK_MS = readNumber(env, issues, "WATCHDOG_TICK_MS", 1000, { min: 100, max: 60_000, integer: true });

  /* --- freshness, ETA, simulator ---------------------------------------- */
  const COUNT_FRESH_MIN = readNumber(env, issues, "COUNT_FRESH_MIN", 120, { min: 1, max: 1440, integer: true });
  const COUNT_STALE_MIN = readNumber(env, issues, "COUNT_STALE_MIN", 360, { min: 2, max: 2880, integer: true });
  const ROAD_FACTOR = readNumber(env, issues, "ROAD_FACTOR", 1.4, { min: 1, max: 3 });
  const AVG_SPEED_KMH = readNumber(env, issues, "AVG_SPEED_KMH", 40, { min: 5, max: 120 });
  const SIM_SPEED = readNumber(env, issues, "SIM_SPEED", 1, { min: 1, max: 1000 });
  const SIMULATOR = readBoolean(env, issues, "SIMULATOR", false);
  const SCENARIO_SPEED = readNumber(env, issues, "SCENARIO_SPEED", 1, { min: 1, max: 1000 });

  /* --- cross-field rules ------------------------------------------------ */
  if (COUNT_STALE_MIN <= COUNT_FRESH_MIN) {
    issues.push("COUNT_STALE_MIN must be greater than COUNT_FRESH_MIN");
  }
  if (OCR_MODE === "gemini" && !GEMINI_API_KEY) {
    issues.push("OCR_MODE=gemini requires GEMINI_API_KEY");
  }
  if (NODE_ENV === "production" && OCR_MODE === "cached") {
    issues.push(
      "OCR_MODE=cached is a test and rehearsal fallback and is refused in production",
    );
  }
  if (NODE_ENV === "production") {
    try {
      const host = new URL(PUBLIC_BASE_URL).hostname;
      if (host === "localhost" || host === "127.0.0.1") {
        issues.push(
          "PUBLIC_BASE_URL must be the public address in production - it is printed into every ambulance QR code",
        );
      }
    } catch {
      /* already reported by readUrl */
    }
  }
  if (SIMULATOR && SCENARIO_SPEED > 1 && ACK_SLA_SEC < 60) {
    issues.push(
      "With SIMULATOR=true and SCENARIO_SPEED above 1, set ACK_SLA_SEC to at least 60 so a human can press Accept",
    );
  }

  if (issues.length > 0) throw new ConfigError(issues);

  return Object.freeze({
    NODE_ENV,
    IS_PRODUCTION: NODE_ENV === "production",
    IS_TEST: NODE_ENV === "test",
    PORT,
    PUBLIC_BASE_URL,
    PROTOTYPE_BANNER,

    JWT_SECRET,
    HMAC_SECRET,
    JWT_TTL_MIN,

    OCR_MODE,
    GEMINI_API_KEY,
    GEMINI_MODEL,
    OCR_TIMEOUT_MS: 4000,
    PHOTO_MAX_BYTES: 5 * 1024 * 1024,
    PHOTO_TTL_MIN: 60,

    /* --- audit ------------------------------------------------------------ */
    ANCHORS_LOG_PATH: "data/anchors.log",
    ANCHOR_INTERVAL_MIN: 60,

    /* --- auth and abuse limits -------------------------------------------- */
    NURSE_TOKEN_TTL_MIN: 30,
    RATE_LIMITS: Object.freeze({
      hospitalLogin: Object.freeze({ limit: 5, windowMs: 5 * 60_000 }),
      adminLogin: Object.freeze({ limit: 5, windowMs: 5 * 60_000 }),
      ambulanceCreate: Object.freeze({ limit: 10, windowMs: 60_000 }),
      ambulanceEnter: Object.freeze({ limit: 20, windowMs: 60_000 }),
      ping: Object.freeze({ limit: 120, windowMs: 60_000 }),
      nurse: Object.freeze({ limit: 10, windowMs: 60_000 }),
    }),

    SEED_CENTER: hasLat && hasLng ? Object.freeze({ lat: SEED_CENTER_LAT, lng: SEED_CENTER_LNG }) : null,
    AMBULANCE_COUNT,

    ACK_SLA_SEC,
    LOCK_WINDOW_MIN,
    LOCK_BUFFER_MIN,
    PING_SEC,
    SILENT_MIN,
    RELEASE_MIN,
    DIVERT_MIN,
    ETA_CLOSE_MIN,
    JUMP_KMH,
    WATCHDOG_TICK_MS,
    MAP_THROTTLE_MS: 2000,

    COUNT_FRESH_MIN,
    COUNT_STALE_MIN,

    ROAD_FACTOR,
    AVG_SPEED_KMH,
    SPEED_EMA_ALPHA: 0.3,
    SPEED_MIN_KMH: 15,
    SPEED_MAX_KMH: 80,
    ETA_CAP_MIN: 180,

    MATCH_WEIGHTS: Object.freeze({ eta: 0.45, beds: 0.3, freshness: 0.15, capability: 0.1 }),
    FRESHNESS_FACTOR: Object.freeze({ FRESH: 1, AGING: 0.6, STALE: 0.25 }),
    CAPABILITY_SCORE: Object.freeze({ EXACT: 1, GENERAL: 0.8 }),
    BED_SCORE_CAP: 3,
    OFFER_FANOUT: 3,
    LOCK_HYSTERESIS_PINGS: 2,

    SIMULATOR,
    SIM_SPEED,
    SCENARIO_SPEED,
    BACKGROUND_SPEED_KMH: 20,
    BACKGROUND_TICK_MS: 2200,
    SIM_AUTO_ACCEPT_MS: 4000,
    BACKGROUND_HERO_REPLAY_ROUTE: "R1",
    BACKGROUND_HERO_REG: "WB-01",
  });
}

/** Frozen singleton used by the server. Throws ConfigError if the env is unsafe. */
export const config = parseConfig(process.env);
