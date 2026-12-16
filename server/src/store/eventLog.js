import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { dirname } from "node:path";

import { DomainError } from "../domain/errors.js";
import { BED_CLASSES } from "../domain/pools.js";

/**
 * Hash-chained audit log (AGENT.md §14).
 *
 * Every event is hashed over its canonical JSON plus the previous hash, so
 * editing any old event breaks every hash after it. The allowlist is the other
 * half of the promise: patient data cannot enter the log even by accident.
 *
 * The honest limit, repeated in the README: anchors.log sits on the same
 * server. Real tamper-evidence needs the head hash published somewhere the
 * admins cannot edit.
 */

export const GENESIS_HASH = "0".repeat(64);

export const EVENT_TYPES = Object.freeze([
  "REQUEST",
  "POOL",
  "OFFER",
  "GATE",
  "ER_FULL",
  "WATCHDOG",
  "AUTH",
  "AUDIT",
]);

/**
 * Fixed reason codes. No free text anywhere in the audit trail (AGENT.md §6).
 * Pool codes first, because §6 defines them and §14 says the list includes them.
 */
export const REASON_CODES = Object.freeze([
  // bed counts — AGENT.md §6
  "NODAL_VERIFY",
  "NODAL_ADJUST",
  "NODAL_SET",
  "NURSE_FREE",
  // machine bed changes
  "LOCK",
  "RELEASE",
  "GATE_OCCUPY",
  // request lifecycle
  "REQUEST_CREATED",
  "OFFER_SENT",
  "OFFER_ACCEPTED",
  "OFFER_REJECTED",
  "OFFER_EXPIRED",
  "OFFER_CANCELLED",
  "ESCALATED",
  "LOCK_FAILED",
  "ER_FULL",
  "REQUEST_EXPIRED",
  "REQUEST_DIVERTED",
  "REQUEST_CANCELLED",
  "REJECTED_ALL",
  // watchdog
  "KEEP_LOCK",
  "SILENT",
  "SILENT_PROMPT",
  "DIVERT_PROMPT",
  "AUTO_RELEASE",
  "LOCK_EXPIRED",
  // auth and audit itself
  "LOGIN",
  "LOGIN_FAILED",
  "AUDIT_ANCHOR",
]);

const EVENT_TYPE_SET = new Set(EVENT_TYPES);
const REASON_CODE_SET = new Set(REASON_CODES);
const BED_CLASS_SET = new Set(BED_CLASSES);

/** Fields a caller may supply. Everything else is rejected by name. */
const INPUT_FIELDS = new Set([
  "type",
  "requestId",
  "hospitalId",
  "fromState",
  "toState",
  "bedClass",
  "gps",
  "reasonCode",
]);

const EVENT_FIELDS = new Set([
  "seq",
  "timestamp",
  ...INPUT_FIELDS,
  "prevHash",
  "hash",
]);

const FORBIDDEN_HINTS = new Set([
  "notes",
  "note",
  "vitals",
  "diagnosis",
  "patient",
  "patientName",
  "patient_name",
  "photo",
  "photoRef",
  "slip",
  "name",
]);

/**
 * Stable JSON: keys sorted, `undefined` dropped. The same object always hashes
 * to the same value, which is what lets a verifier recompute months later.
 */
export function canonicalJson(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  const body = keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",");
  return `{${body}}`;
}

export function hashEvent(prevHash, eventWithoutHash) {
  return createHash("sha256")
    .update(prevHash + canonicalJson(eventWithoutHash))
    .digest("hex");
}

function reject(field, reason) {
  return new DomainError(
    "AUDIT_FIELD_REJECTED",
    `Audit field "${field}" is not allowed (${reason})`,
  );
}

/**
 * Validates one event input and returns a clean copy containing only allowlisted
 * fields. Throws before anything reaches the chain.
 */
export function validateEventInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new DomainError("AUDIT_FIELD_REJECTED", "An audit event must be an object");
  }

  for (const key of Object.keys(input)) {
    if (FORBIDDEN_HINTS.has(key)) {
      throw reject(key, "patient data and free text are never audited");
    }
    if (!INPUT_FIELDS.has(key)) {
      throw reject(key, "not on the allowlist");
    }
  }

  if (!EVENT_TYPE_SET.has(input.type)) {
    throw new DomainError(
      "AUDIT_TYPE_UNKNOWN",
      `Unknown audit type "${input.type}"`,
    );
  }
  if (!REASON_CODE_SET.has(input.reasonCode)) {
    throw new DomainError(
      "AUDIT_REASON_UNKNOWN",
      `Unknown reason code "${input.reasonCode}"`,
    );
  }

  const clean = { type: input.type, reasonCode: input.reasonCode };

  for (const key of ["requestId", "hospitalId", "fromState", "toState"]) {
    if (input[key] === undefined || input[key] === null) continue;
    if (typeof input[key] !== "string" || input[key].trim() === "") {
      throw new DomainError(
        "AUDIT_FIELD_REJECTED",
        `Audit field "${key}" must be a non-empty string`,
      );
    }
    clean[key] = input[key];
  }

  if (input.bedClass !== undefined && input.bedClass !== null) {
    if (!BED_CLASS_SET.has(input.bedClass)) {
      throw new DomainError(
        "AUDIT_FIELD_REJECTED",
        `Unknown bedClass "${input.bedClass}"`,
      );
    }
    clean.bedClass = input.bedClass;
  }

  if (input.gps !== undefined && input.gps !== null) {
    const gps = input.gps;
    if (
      typeof gps !== "object" ||
      !Number.isFinite(gps.lat) ||
      !Number.isFinite(gps.lng)
    ) {
      throw new DomainError(
        "AUDIT_FIELD_REJECTED",
        "Audit gps must be {lat, lng} with finite numbers",
      );
    }
    clean.gps = { lat: gps.lat, lng: gps.lng };
  }

  return clean;
}

/**
 * Recomputes a whole chain. Pure, so tests can hand it a tampered copy.
 *
 * Returns { ok:true, count, head, lastSeq } or
 *         { ok:false, reason, brokenAt }.
 */
export function verifyChain(events, { anchoredHead = null } = {}) {
  if (!Array.isArray(events)) {
    throw new DomainError("AUDIT_INVALID", "verifyChain needs an array of events");
  }

  let prevHash = GENESIS_HASH;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const expectedSeq = index + 1;

    if (!event || typeof event !== "object") {
      return { ok: false, reason: "MALFORMED_EVENT", brokenAt: expectedSeq };
    }
    if (event.seq !== expectedSeq) {
      return { ok: false, reason: "SEQ_GAP", brokenAt: expectedSeq };
    }
    for (const key of Object.keys(event)) {
      if (!EVENT_FIELDS.has(key)) {
        return { ok: false, reason: "EXTRA_FIELD", brokenAt: expectedSeq };
      }
    }
    if (event.prevHash !== prevHash) {
      return { ok: false, reason: "PREV_MISMATCH", brokenAt: expectedSeq };
    }

    const { hash, ...body } = event;
    if (hash !== hashEvent(prevHash, body)) {
      return { ok: false, reason: "HASH_MISMATCH", brokenAt: expectedSeq };
    }
    prevHash = hash;
  }

  if (anchoredHead) {
    if (!Number.isInteger(anchoredHead.seq) || anchoredHead.seq < 0) {
      throw new DomainError("AUDIT_INVALID", "anchoredHead.seq must be an integer");
    }
    if (events.length < anchoredHead.seq) {
      return {
        ok: false,
        reason: "TRUNCATED",
        brokenAt: anchoredHead.seq,
      };
    }
    if (anchoredHead.seq > 0) {
      const anchoredEvent = events[anchoredHead.seq - 1];
      if (anchoredEvent.hash !== anchoredHead.hash) {
        return {
          ok: false,
          reason: "HEAD_MISMATCH",
          brokenAt: anchoredHead.seq,
        };
      }
    }
  }

  return {
    ok: true,
    count: events.length,
    lastSeq: events.length,
    head: prevHash,
  };
}

function parseAnchorLine(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new DomainError("AUDIT_ANCHOR_CORRUPT", "anchors.log contains a corrupt line");
  }
  if (
    !parsed ||
    !Number.isInteger(parsed.seq) ||
    typeof parsed.hash !== "string" ||
    !/^[0-9a-f]{64}$/.test(parsed.hash) ||
    !Number.isFinite(parsed.timestamp)
  ) {
    throw new DomainError("AUDIT_ANCHOR_CORRUPT", "anchors.log contains a corrupt line");
  }
  return parsed;
}

/**
 * @param {object} [options]
 * @param {() => number} [options.clock]  injectable for deterministic tests
 * @param {string|null} [options.anchorsPath]  null keeps anchors in memory only
 */
export function createEventLog({ clock = Date.now, anchorsPath = null } = {}) {
  const events = [];
  const memoryAnchors = [];

  function all() {
    return structuredClone(events);
  }

  function append(input) {
    const clean = validateEventInput(input);
    const seq = events.length + 1;
    const timestamp = clock();
    if (!Number.isFinite(timestamp)) {
      throw new DomainError("INVALID_TIME", "The audit clock returned a non-number");
    }

    const body = {
      seq,
      timestamp,
      ...clean,
      prevHash: events.length ? events[events.length - 1].hash : GENESIS_HASH,
    };
    const event = Object.freeze({ ...body, hash: hashEvent(body.prevHash, body) });
    events.push(event);
    return event;
  }

  function latestAnchor() {
    if (anchorsPath) {
      if (!existsSync(anchorsPath)) return null;
      const lines = readFileSync(anchorsPath, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim() !== "");
      if (lines.length === 0) return null;
      return parseAnchorLine(lines[lines.length - 1]);
    }
    return memoryAnchors.length ? { ...memoryAnchors[memoryAnchors.length - 1] } : null;
  }

  function anchor() {
    const head = events.length
      ? events[events.length - 1].hash
      : GENESIS_HASH;
    const record = { seq: events.length, hash: head, timestamp: clock() };
    memoryAnchors.push(record);

    if (anchorsPath) {
      mkdirSync(dirname(anchorsPath), { recursive: true });
      appendFileSync(anchorsPath, `${JSON.stringify(record)}\n`, "utf8");
    }
    return { ...record };
  }

  function verify({ anchoredHead } = {}) {
    const anchorToCheck = anchoredHead === undefined ? latestAnchor() : anchoredHead;
    return verifyChain(events, { anchoredHead: anchorToCheck });
  }

  /**
   * Starts a fresh chain (AGENT.md §17.1 step 6, used by `npm run reset` and
   * the simulator's story reset). The caller archives/truncates the on-disk
   * anchors file first; in-memory anchors are cleared here.
   */
  function reset() {
    events.length = 0;
    memoryAnchors.length = 0;
  }

  return {
    append,
    all,
    anchor,
    latestAnchor,
    verify,
    reset,
    get lastSeq() {
      return events.length;
    },
    get head() {
      return events.length ? events[events.length - 1].hash : GENESIS_HASH;
    },
  };
}
