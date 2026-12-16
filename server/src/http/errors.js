import { DomainError } from "../domain/errors.js";

/**
 * One place that turns a coded error into an HTTP status. The codes are part of
 * the API contract (AGENT.md §11), so the UI can switch on them without parsing
 * messages.
 */

const STATUS_BY_CODE = Object.freeze({
  /* auth */
  UNAUTHORIZED: 401,
  AUTH_EXPIRED: 401,
  AUTH_INVALID: 401,
  ACTION_INVALID: 401,
  ACTION_ALREADY_CONSUMED: 409,
  FORBIDDEN: 403,
  FORBIDDEN_HOSPITAL: 403,
  FORBIDDEN_REQUEST: 403,
  FORBIDDEN_ROLE: 403,

  /* gate passes */
  PASS_INVALID: 403,
  PASS_WRONG_HOSPITAL: 403,
  PASS_EXPIRED: 410,
  PASS_STALE_EPOCH: 410,
  PASS_ALREADY_USED: 410,

  /* slip photos */
  PHOTO_REQUIRED: 400,
  INVALID_IMAGE: 400,
  PHOTO_TOO_LARGE: 413,
  PHOTO_GONE: 410,

  /* lookups */
  NOT_FOUND: 404,
  UNKNOWN_HOSPITAL: 404,
  UNKNOWN_POOL: 404,
  UNKNOWN_AMBULANCE: 404,
  REQUEST_NOT_FOUND: 404,

  /* state conflicts */
  NO_VACANCY: 409,
  COUNT_BELOW_LOCKED: 409,
  ACTIVE_REQUEST_EXISTS: 409,
  NOT_OFFERED: 409,
  OFFER_EXPIRED: 410,
  NOT_ACCEPTED: 409,
  NOT_LOCKED: 409,
  NO_LOCK: 409,
  INVALID_STATE: 409,
  FINAL: 409,

  /* input */
  INVALID_INPUT: 400,
  INVALID_REQUEST: 400,
  INVALID_BED_CLASS: 400,
  INVALID_POOL: 400,
  INVALID_TIME: 400,
  INVALID_REASON: 400,
  INVALID_COORDINATE: 400,
  INVALID_DISTANCE: 400,
  INVALID_SPEED: 400,
  INVALID_ACTOR: 400,
  INVALID_FRESHNESS: 400,
  VALIDATION_FAILED: 400,
  NOTIFIER_SENSITIVE_DATA: 400,

  /* audit input */
  AUDIT_FIELD_REJECTED: 400,
  AUDIT_TYPE_UNKNOWN: 400,
  AUDIT_REASON_UNKNOWN: 400,
  AUDIT_INVALID: 400,
  AUDIT_ANCHOR_CORRUPT: 500,

  /* invariants that mean a bug, not a bad request */
  POOL_INVARIANT: 500,
});

export function statusForCode(code) {
  return STATUS_BY_CODE[code] ?? 400;
}

const INTERNAL_CODES = new Set([
  "INTERNAL",
  "POOL_INVARIANT",
  "AUDIT_ANCHOR_CORRUPT",
]);

/** Shape one error for the response. Never leaks an internal message. */
export function toHttpError(error) {
  if (error?.type === "entity.too.large" || error?.status === 413) {
    return { status: 413, code: "PAYLOAD_TOO_LARGE", message: "Request body is too large" };
  }

  if (error instanceof DomainError) {
    const status = statusForCode(error.code);
    const internal = status >= 500 || INTERNAL_CODES.has(error.code);
    return {
      status,
      code: error.code,
      message: internal ? undefined : error.message,
    };
  }

  const status = Number(error?.status ?? error?.statusCode ?? 500);
  if (status === 400) {
    return { status: 400, code: "BAD_REQUEST", message: "Malformed request" };
  }
  return { status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500, code: "INTERNAL" };
}
