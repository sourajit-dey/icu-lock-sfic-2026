import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import jwt from "jsonwebtoken";

import { config as defaultConfig } from "../config.js";
import { DomainError } from "../domain/errors.js";
import { BED_CLASSES } from "../domain/pools.js";

/**
 * Signed credentials (AGENT.md §13).
 *
 * Four token kinds, deliberately separate:
 *   - ambulance token: HMAC over the registration number. Rotating HMAC_SECRET
 *     invalidates every QR sheet at once.
 *   - hospital/admin session: a short-lived JWT carrying the role, so a hospital
 *     token can never be replayed against an admin route.
 *   - nurse action: a one-time HMAC-signed token for one hospital, one bed
 *     class and one prompt. Single use is enforced by the store (jti).
 *   - gate pass: a signed token for one request at one hospital. It carries the
 *     lock epoch so a pass from before an ER Full handoff stops working.
 *
 * Everything is pure with respect to the clock: the `clock` is injectable and
 * jsonwebtoken's own expiry uses the real Date.now, which is what makes JWTs
 * expire in production and in the fake-timer tests.
 */

const BED_CLASS_SET = new Set(BED_CLASSES);

function unauthorized(message = "Token missing, invalid or expired") {
  return new DomainError("UNAUTHORIZED", message);
}

function safeEqualText(a, b) {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function createTokens({ config = defaultConfig, clock = Date.now } = {}) {
  const hmac = (label) =>
    createHmac("sha256", config.HMAC_SECRET).update(label).digest("base64url");

  const ambulanceSignature = (vehicleReg) => hmac(`ambulance.v1.${vehicleReg}`);

  /* ------------------------------------------------------------------------
     Ambulance token
     ---------------------------------------------------------------------- */

  function issueAmbulanceToken(vehicleReg) {
    const reg = String(vehicleReg ?? "").trim().toUpperCase();
    if (!reg) {
      throw new DomainError("INVALID_INPUT", "vehicleReg is required");
    }
    return `v1.${Buffer.from(reg, "utf8").toString("base64url")}.${ambulanceSignature(reg)}`;
  }

  function verifyAmbulanceToken(token) {
    if (typeof token !== "string" || token.trim() === "") {
      throw unauthorized("An ambulance token is required");
    }
    const parts = token.trim().split(".");
    if (parts.length !== 3 || parts[0] !== "v1") throw unauthorized();

    let vehicleReg;
    try {
      vehicleReg = Buffer.from(parts[1], "base64url").toString("utf8").trim().toUpperCase();
    } catch {
      throw unauthorized();
    }
    if (!vehicleReg) throw unauthorized();
    if (!safeEqualText(ambulanceSignature(vehicleReg), parts[2])) throw unauthorized();

    return { role: "AMBULANCE", vehicleReg };
  }

  /* ------------------------------------------------------------------------
     Hospital and admin sessions
     ---------------------------------------------------------------------- */

  function issueHospitalToken(hospitalId) {
    if (typeof hospitalId !== "string" || hospitalId.trim() === "") {
      throw new DomainError("INVALID_INPUT", "hospitalId is required");
    }
    return jwt.sign({ role: "HOSPITAL", hospitalId }, config.JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: `${config.JWT_TTL_MIN}m`,
    });
  }

  function issueAdminToken() {
    return jwt.sign({ role: "ADMIN" }, config.JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: `${config.JWT_TTL_MIN}m`,
    });
  }

  function verifySessionToken(token) {
    if (typeof token !== "string" || token.trim() === "") {
      throw unauthorized("A session token is required");
    }
    let payload;
    try {
      payload = jwt.verify(token.trim(), config.JWT_SECRET, {
        algorithms: ["HS256"],
      });
    } catch (error) {
      if (error?.name === "TokenExpiredError") {
        throw new DomainError("AUTH_EXPIRED", "Session expired - sign in again");
      }
      throw unauthorized();
    }

    if (payload?.role === "HOSPITAL" && typeof payload.hospitalId === "string") {
      return { role: "HOSPITAL", hospitalId: payload.hospitalId };
    }
    if (payload?.role === "ADMIN") return { role: "ADMIN" };
    throw unauthorized();
  }

  /**
   * Expiry of a verified session, in epoch milliseconds. Only used by the
   * socket layer to schedule `auth:expired`; decode is safe because the caller
   * verifies the signature first. Ambulance HMAC tokens have no expiry.
   */
  function sessionExpiresAt(token) {
    if (typeof token !== "string" || token.trim() === "") return null;
    try {
      const payload = jwt.decode(token.trim());
      return Number.isFinite(payload?.exp) ? payload.exp * 1000 : null;
    } catch {
      return null;
    }
  }

  /* ------------------------------------------------------------------------
     Nurse one-time action token
     ---------------------------------------------------------------------- */

  function issueNurseAction({ hospitalId, bedClass, promptId }) {
    if (typeof hospitalId !== "string" || hospitalId.trim() === "") {
      throw new DomainError("INVALID_INPUT", "hospitalId is required");
    }
    if (!BED_CLASS_SET.has(bedClass)) {
      throw new DomainError("INVALID_BED_CLASS", `Unknown bedClass "${bedClass}"`);
    }
    if (typeof promptId !== "string" || promptId.trim() === "") {
      throw new DomainError("INVALID_INPUT", "promptId is required");
    }

    const jti = randomUUID();
    const token = jwt.sign(
      { kind: "NURSE_ACTION", hospitalId, bedClass, promptId, jti },
      config.HMAC_SECRET,
      {
        algorithm: "HS256",
        audience: "nurse",
        expiresIn: `${config.NURSE_TOKEN_TTL_MIN}m`,
      },
    );
    return { token, jti, expiresInSec: config.NURSE_TOKEN_TTL_MIN * 60 };
  }

  function verifyNurseAction(token) {
    if (typeof token !== "string" || token.trim() === "") {
      throw new DomainError("ACTION_INVALID", "An action token is required");
    }
    let payload;
    try {
      payload = jwt.verify(token.trim(), config.HMAC_SECRET, {
        algorithms: ["HS256"],
        audience: "nurse",
      });
    } catch (error) {
      if (error?.name === "TokenExpiredError") {
        throw new DomainError("AUTH_EXPIRED", "This action link has expired");
      }
      throw new DomainError("ACTION_INVALID", "This action link is not valid");
    }
    if (
      payload?.kind !== "NURSE_ACTION" ||
      typeof payload.hospitalId !== "string" ||
      typeof payload.promptId !== "string" ||
      typeof payload.jti !== "string" ||
      !BED_CLASS_SET.has(payload.bedClass)
    ) {
      throw new DomainError("ACTION_INVALID", "This action link is not valid");
    }
    return payload;
  }

  /* ------------------------------------------------------------------------
     Gate pass
     ---------------------------------------------------------------------- */

  function issuePass({ requestId, hospitalId, bedClass, lockEpoch, expiresAt }) {
    if (typeof requestId !== "string" || requestId === "") {
      throw new DomainError("INVALID_INPUT", "requestId is required");
    }
    if (typeof hospitalId !== "string" || hospitalId === "") {
      throw new DomainError("INVALID_INPUT", "hospitalId is required");
    }
    if (!BED_CLASS_SET.has(bedClass)) {
      throw new DomainError("INVALID_BED_CLASS", `Unknown bedClass "${bedClass}"`);
    }
    if (!Number.isInteger(lockEpoch) || lockEpoch < 0) {
      throw new DomainError("INVALID_INPUT", "lockEpoch must be a non-negative integer");
    }
    if (!Number.isFinite(expiresAt)) {
      throw new DomainError("INVALID_TIME", "expiresAt must be epoch milliseconds");
    }

    return jwt.sign(
      {
        kind: "PASS",
        requestId,
        hospitalId,
        bedClass,
        lockEpoch,
        exp: Math.ceil(expiresAt / 1000),
      },
      config.JWT_SECRET,
      { algorithm: "HS256" },
    );
  }

  function verifyPass(token) {
    if (typeof token !== "string" || token.trim() === "") {
      throw new DomainError("PASS_INVALID", "A gate pass is required");
    }
    let payload;
    try {
      payload = jwt.verify(token.trim(), config.JWT_SECRET, {
        algorithms: ["HS256"],
        // Passes are checked against the injectable clock below, so a demo
        // running on a fixed clock and a production server behave the same.
        ignoreExpiration: true,
      });
    } catch {
      throw new DomainError("PASS_INVALID", "This pass is not valid");
    }
    if (
      payload?.kind !== "PASS" ||
      typeof payload.requestId !== "string" ||
      typeof payload.hospitalId !== "string" ||
      !BED_CLASS_SET.has(payload.bedClass) ||
      !Number.isInteger(payload.lockEpoch) ||
      !Number.isFinite(payload.exp)
    ) {
      throw new DomainError("PASS_INVALID", "This pass is not valid");
    }
    if (payload.exp * 1000 <= clock()) {
      throw new DomainError("PASS_EXPIRED", "This pass has expired");
    }
    return payload;
  }

  /**
   * A pass is issued only while the request is locked. The expiry is the lock
   * deadline, so a stale pass cannot outlive the bed it was issued for.
   * Returns null for any other state: callers put it in the payload as-is.
   */
  function passForRequest(request) {
    if (request?.state !== "LOCKED" || !Number.isFinite(request.lockExpiresAt)) {
      return null;
    }
    return issuePass({
      requestId: request.id,
      hospitalId: request.acceptedHospitalId,
      bedClass: request.bedClass,
      lockEpoch: request.lockEpoch,
      expiresAt: request.lockExpiresAt,
    });
  }

  return {
    issueAmbulanceToken,
    verifyAmbulanceToken,
    issueHospitalToken,
    issueAdminToken,
    verifySessionToken,
    sessionExpiresAt,
    issueNurseAction,
    verifyNurseAction,
    issuePass,
    verifyPass,
    passForRequest,
  };
}
