import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  GENESIS_HASH,
  canonicalJson,
  createEventLog,
  hashEvent,
  verifyChain,
} from "../src/store/eventLog.js";

const CLOCK = 1_767_000_000_000;
const newLog = () => createEventLog({ clock: () => CLOCK });

const event = (overrides = {}) => ({
  type: "REQUEST",
  reasonCode: "REQUEST_CREATED",
  requestId: "r1",
  ...overrides,
});

const threeEvents = () => {
  const log = newLog();
  log.append(event({ fromState: "CREATED", toState: "OFFERED", reasonCode: "OFFER_SENT" }));
  log.append(event({ reasonCode: "OFFER_ACCEPTED", toState: "PRE_ACCEPTED" }));
  log.append(event({ reasonCode: "LOCK", toState: "LOCKED", bedClass: "L2_ICU" }));
  return log;
};

let tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
});

describe("append and chain shape", () => {
  it("numbers events from 1 and links to the genesis hash", () => {
    const log = newLog();
    const first = log.append(event());
    const second = log.append(event({ requestId: "r2" }));

    expect(first.seq).toBe(1);
    expect(first.prevHash).toBe(GENESIS_HASH);
    expect(second.prevHash).toBe(first.hash);
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(log.lastSeq).toBe(2);
    expect(log.head).toBe(second.hash);
  });

  it("freezes what it returns", () => {
    const log = newLog();
    const appended = log.append(event());
    expect(Object.isFrozen(appended)).toBe(true);
  });

  it("hashes the canonical body and the previous hash", () => {
    const log = newLog();
    const appended = log.append(event());
    const { hash, ...body } = appended;
    expect(hash).toBe(hashEvent(body.prevHash, body));
    expect(
      hashEvent("a".repeat(64), body),
    ).not.toBe(hash);
  });
});

describe("canonical JSON", () => {
  it("ignores key insertion order", () => {
    const a = { b: 1, a: [2, { d: 4, c: 3 }] };
    const b = { a: [2, { c: 3, d: 4 }], b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });

  it("drops undefined fields instead of serialising them", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});

describe("verifyChain", () => {
  it("accepts an untouched chain", () => {
    const log = threeEvents();
    const result = verifyChain(log.all());
    expect(result).toMatchObject({ ok: true, count: 3, lastSeq: 3 });
    expect(result.head).toBe(log.head);
  });

  it("reports the seq of an edited event", () => {
    const log = threeEvents();
    const tampered = log.all();
    tampered[1] = { ...tampered[1], toState: "LOCKED" };
    expect(verifyChain(tampered)).toMatchObject({
      ok: false,
      reason: "HASH_MISMATCH",
      brokenAt: 2,
    });
  });

  it("detects an edited prevHash", () => {
    const log = threeEvents();
    const tampered = log.all();
    tampered[2] = { ...tampered[2], prevHash: "f".repeat(64) };
    expect(verifyChain(tampered)).toMatchObject({
      ok: false,
      reason: "PREV_MISMATCH",
      brokenAt: 3,
    });
  });

  it("detects a deleted middle event", () => {
    const log = threeEvents();
    const tampered = log.all();
    tampered.splice(1, 1);
    expect(verifyChain(tampered)).toMatchObject({
      ok: false,
      reason: "SEQ_GAP",
      brokenAt: 2,
    });
  });

  it("detects truncation against an anchor", () => {
    const log = threeEvents();
    const anchoredHead = log.anchor();
    const truncated = log.all().slice(0, 2);
    expect(verifyChain(truncated, { anchoredHead })).toMatchObject({
      ok: false,
      reason: "TRUNCATED",
      brokenAt: 3,
    });
  });

  it("detects a rewritten anchor head", () => {
    const log = threeEvents();
    expect(
      verifyChain(log.all(), {
        anchoredHead: { seq: 3, hash: "f".repeat(64) },
      }),
    ).toMatchObject({ ok: false, reason: "HEAD_MISMATCH", brokenAt: 3 });
  });

  it("accepts a chain that grew past the anchor", () => {
    const log = threeEvents();
    const anchoredHead = log.anchor();
    log.append(event({ requestId: "r9" }));
    expect(verifyChain(log.all(), { anchoredHead })).toMatchObject({ ok: true, count: 4 });
  });

  it("rejects an event with a field outside the shape", () => {
    const log = threeEvents();
    const tampered = log.all();
    tampered[0] = { ...tampered[0], notes: "free text" };
    expect(verifyChain(tampered)).toMatchObject({
      ok: false,
      reason: "EXTRA_FIELD",
      brokenAt: 1,
    });
  });
});

describe("the allowlist", () => {
  it.each(["notes", "vitals", "diagnosis", "patientName", "photoRef", "slip"])(
    "refuses %s by name",
    (field) => {
      const log = newLog();
      expect(() => log.append(event({ [field]: "anything" }))).toThrowError(
        new RegExp(field),
      );
      expect(log.lastSeq).toBe(0);
    },
  );

  it("refuses an unknown reason code", () => {
    const log = newLog();
    expect(() => log.append(event({ reasonCode: "FREE_TEXT" }))).toThrowError(
      /Unknown reason code/,
    );
  });

  it("refuses an unknown event type", () => {
    const log = newLog();
    expect(() => log.append(event({ type: "DEBUG" }))).toThrowError(
      /Unknown audit type/,
    );
  });

  it("refuses a malformed GPS fix", () => {
    const log = newLog();
    expect(() => log.append(event({ gps: { lat: "x", lng: 0 } }))).toThrowError(
      /gps/,
    );
    expect(() => log.append(event({ gps: { lat: 22.57, lng: 88.36 } }))).not.toThrow();
  });

  it("refuses an unknown bed class", () => {
    const log = newLog();
    expect(() => log.append(event({ bedClass: "WARD" }))).toThrowError(/bedClass/);
  });
});

describe("anchors on disk", () => {
  it("writes NDJSON and reads the latest anchor back", () => {
    const dir = mkdtempSync(join(tmpdir(), "icu-audit-"));
    tempDirs.push(dir);
    const anchorsPath = join(dir, "anchors.log");
    const log = createEventLog({ clock: () => CLOCK, anchorsPath });

    log.append(event());
    const first = log.anchor();
    log.append(event({ requestId: "r2" }));
    const second = log.anchor();

    expect(second.seq).toBe(2);
    expect(log.latestAnchor()).toEqual(second);
    expect(first.hash).not.toBe(second.hash);

    const lines = readFileSync(anchorsPath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1])).toEqual(second);
  });

  it("verifies against the on-disk anchor automatically", () => {
    const dir = mkdtempSync(join(tmpdir(), "icu-audit-"));
    tempDirs.push(dir);
    const anchorsPath = join(dir, "anchors.log");
    const log = createEventLog({ clock: () => CLOCK, anchorsPath });
    log.append(event());
    log.anchor();
    log.append(event({ requestId: "r2" }));

    expect(log.verify()).toMatchObject({ ok: true, count: 2 });
    expect(log.verify({ anchoredHead: null })).toMatchObject({ ok: true, count: 2 });
  });

  it("fails loudly on a corrupt anchor file", () => {
    const dir = mkdtempSync(join(tmpdir(), "icu-audit-"));
    tempDirs.push(dir);
    const anchorsPath = join(dir, "anchors.log");
    const log = createEventLog({ clock: () => CLOCK, anchorsPath });
    log.append(event());
    log.anchor();
    appendFileSync(anchorsPath, "not json\n", "utf8");

    expect(() => log.latestAnchor()).toThrowError(/corrupt/);
  });
});
