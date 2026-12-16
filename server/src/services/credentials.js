import { randomInt, timingSafeEqual } from "node:crypto";

import { DomainError } from "../domain/errors.js";

/**
 * Hospital PINs and the ambulance allowlist (AGENT.md §13, §17.1).
 *
 * PINs are generated once by `npm run reset` and printed on the credentials
 * card. They are compared in constant time so a wrong PIN leaks nothing beyond
 * "no". The allowlist is what stops a random registration number from minting a
 * working ambulance token: the QR carries the token, the server checks the
 * vehicle is one it issued.
 */

const normaliseReg = (value) => String(value ?? "").trim().toUpperCase();

function safeEqualText(a, b) {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Six digits, leading zeros preserved. */
export function generatePin() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function createCredentials({
  hospitalPins = {},
  adminPin = null,
  vehicles = [],
} = {}) {
  const pins = new Map();
  for (const [hospitalId, pin] of Object.entries(hospitalPins)) {
    if (typeof hospitalId !== "string" || hospitalId.trim() === "") {
      throw new DomainError("INVALID_INPUT", "A hospital PIN needs a hospital id");
    }
    if (typeof pin !== "string" || pin.length < 4) {
      throw new DomainError(
        "INVALID_INPUT",
        `Hospital ${hospitalId} needs a PIN of at least 4 characters`,
      );
    }
    pins.set(hospitalId, pin);
  }

  if (adminPin !== null && (typeof adminPin !== "string" || adminPin.length < 4)) {
    throw new DomainError("INVALID_INPUT", "The admin PIN needs at least 4 characters");
  }

  const allowedVehicles = new Set(vehicles.map(normaliseReg).filter(Boolean));
  const enforceAllowlist = allowedVehicles.size > 0;

  return Object.freeze({
    hospitalIds: () => [...pins.keys()],
    hospitalPinFor: (hospitalId) => pins.get(hospitalId) ?? null,
    adminPinFor: () => adminPin ?? null,

    /** False for unknown hospitals too: login never reveals which ids exist. */
    checkHospitalPin(hospitalId, pin) {
      const expected = pins.get(hospitalId);
      if (expected === undefined) {
        safeEqualText(String(pin ?? ""), "000000");
        return false;
      }
      return safeEqualText(String(pin ?? ""), expected);
    },

    checkAdminPin(pin) {
      if (adminPin === null) {
        safeEqualText(String(pin ?? ""), "000000");
        return false;
      }
      return safeEqualText(String(pin ?? ""), adminPin);
    },

    /** With no list configured (tests, early boot) every vehicle is accepted. */
    allowsVehicle(vehicleReg) {
      if (!enforceAllowlist) return true;
      return allowedVehicles.has(normaliseReg(vehicleReg));
    },

    /** Dev-only: returns the admin PIN (never exposed in production). */
    adminPinFor: () => adminPin ?? null,

    vehicles: () => [...allowedVehicles],
  });
}

/** Used by `npm run reset`: random PINs for every hospital plus the admin. */
export function generateCredentials({
  hospitalIds = [],
  vehicles = [],
  adminPin = generatePin(),
  hospitalPins = null,
} = {}) {
  const pins =
    hospitalPins ??
    Object.fromEntries(hospitalIds.map((hospitalId) => [hospitalId, generatePin()]));
  return createCredentials({ hospitalPins: pins, adminPin, vehicles });
}
