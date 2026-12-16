import { describe, expect, it } from "vitest";

import {
  acceptOffer,
  cancel,
  createRequest,
  erFull,
  escalate,
  expireOffer,
  gateScan,
  giveUp,
  isActive,
  isFinal,
  lockBed,
  lockFailed,
  OFFER_STATUS,
  offerRequest,
  recordPing,
  rejectOffer,
  release,
  STATE,
} from "../src/domain/state.js";
import { NOW } from "./helpers/domain.js";

const base = () =>
  createRequest({
    id: "r1",
    vehicleReg: "wb-01",
    bedClass: "L2_ICU",
    now: NOW,
  });

const offered = () =>
  offerRequest(base(), {
    hospitalIds: ["h1", "h2", "h3"],
    deadlineAt: NOW + 45_000,
    now: NOW,
  }).request;

const preAccepted = () =>
  acceptOffer(offered(), { hospitalId: "h1", etaMin: 60, now: NOW }).request;

const locked = () =>
  acceptOffer(offered(), { hospitalId: "h1", etaMin: 20, now: NOW }).request;

describe("createRequest", () => {
  it("starts in CREATED with no offers and epoch 0", () => {
    const request = base();
    expect(request.state).toBe(STATE.CREATED);
    expect(request.offers).toEqual([]);
    expect(request.lockEpoch).toBe(0);
    expect(request.acceptedHospitalId).toBeNull();
    expect(request.vehicleReg).toBe("WB-01");
  });

  it("rejects an unknown bed class", () => {
    expect(() =>
      createRequest({ id: "r1", vehicleReg: "WB-01", bedClass: "WARD", now: NOW }),
    ).toThrowError(/bedClass/);
  });

  it("rejects a missing registration", () => {
    expect(() =>
      createRequest({ id: "r1", vehicleReg: "  ", bedClass: "L2_ICU", now: NOW }),
    ).toThrowError(/vehicleReg/);
  });
});

describe("offerRequest", () => {
  it("creates one pending offer per hospital with a deadline", () => {
    const result = offerRequest(base(), {
      hospitalIds: ["h1", "h2", "h3"],
      deadlineAt: NOW + 45_000,
      now: NOW,
    });
    expect(result.changed).toBe(true);
    expect(result.request.state).toBe(STATE.OFFERED);
    expect(result.request.offers).toHaveLength(3);
    expect(result.request.offers[0]).toMatchObject({
      hospitalId: "h1",
      status: "PENDING",
      deadlineAt: NOW + 45_000,
    });
  });

  it("is idempotent for the same fan-out", () => {
    const first = offered();
    const repeat = offerRequest(first, {
      hospitalIds: ["h3", "h1", "h2"],
      deadlineAt: NOW + 45_000,
      now: NOW,
    });
    expect(repeat.changed).toBe(false);
    expect(repeat.reason).toBe("ALREADY_OFFERED");
  });

  it("refuses a second different fan-out", () => {
    const repeat = offerRequest(offered(), {
      hospitalIds: ["h1"],
      deadlineAt: NOW + 45_000,
      now: NOW,
    });
    expect(repeat.changed).toBe(false);
    expect(repeat.reason).toBe("INVALID_STATE");
  });

  it("rejects a deadline in the past", () => {
    expect(() =>
      offerRequest(base(), {
        hospitalIds: ["h1"],
        deadlineAt: NOW,
        now: NOW,
      }),
    ).toThrowError(/future/);
  });
});

describe("acceptOffer", () => {
  it("pre-accepts when the ambulance is far, without touching a bed", () => {
    const result = acceptOffer(offered(), { hospitalId: "h1", etaMin: 60, now: NOW });
    expect(result.request.state).toBe(STATE.PRE_ACCEPTED);
    expect(result.effects).toEqual([]);
    expect(result.request.acceptedHospitalId).toBe("h1");
    // First accept wins: the other pending offers are withdrawn.
    expect(result.request.offers.map((offer) => offer.status)).toEqual([
      "ACCEPTED",
      "CANCELLED",
      "CANCELLED",
    ]);
  });

  it("locks at once when the ETA is already inside the window", () => {
    const result = acceptOffer(offered(), { hospitalId: "h1", etaMin: 20, now: NOW });
    expect(result.request.state).toBe(STATE.LOCKED);
    expect(result.effects).toEqual([
      { type: "LOCK_BED", hospitalId: "h1", bedClass: "L2_ICU" },
    ]);
    expect(result.request.lockExpiresAt).toBe(NOW + 35 * 60_000);
  });

  it("is idempotent for the same hospital", () => {
    const first = acceptOffer(offered(), { hospitalId: "h1", etaMin: 60, now: NOW });
    const repeat = acceptOffer(first.request, {
      hospitalId: "h1",
      etaMin: 60,
      now: NOW + 1_000,
    });
    expect(repeat.changed).toBe(false);
    expect(repeat.reason).toBe("ALREADY_ACCEPTED");
  });

  it("lets a second hospital lose the race without changing state", () => {
    const first = acceptOffer(offered(), { hospitalId: "h1", etaMin: 60, now: NOW });
    const second = acceptOffer(first.request, {
      hospitalId: "h2",
      etaMin: 60,
      now: NOW + 1_000,
    });
    expect(second.changed).toBe(false);
    expect(second.reason).toBe("NOT_OFFERED");
    expect(second.request.acceptedHospitalId).toBe("h1");
  });

  it("refuses a hospital that was never offered", () => {
    const result = acceptOffer(offered(), { hospitalId: "h9", etaMin: 10, now: NOW });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("NOT_OFFERED");
  });

  it("refuses an offer after its ACK deadline, even before the watchdog ticks", () => {
    const result = acceptOffer(offered(), {
      hospitalId: "h1",
      etaMin: 10,
      now: NOW + 45_000,
    });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("OFFER_EXPIRED");
  });
});

describe("rejectOffer", () => {
  it("keeps the request OFFERED while another hospital is pending", () => {
    const result = rejectOffer(offered(), { hospitalId: "h1", now: NOW });
    expect(result.request.state).toBe(STATE.OFFERED);
    expect(result.request.offers[0].status).toBe("REJECTED");
  });

  it("ends in REJECTED_ALL when every candidate said no", () => {
    let request = offered();
    for (const hospitalId of ["h1", "h2", "h3"]) {
      request = rejectOffer(request, { hospitalId, now: NOW }).request;
    }
    expect(request.state).toBe(STATE.REJECTED_ALL);
    expect(isFinal(request.state)).toBe(true);
  });

  it("does nothing after the request is final", () => {
    const rejectedAll = { ...offered(), state: STATE.REJECTED_ALL };
    expect(rejectOffer(rejectedAll, { hospitalId: "h1", now: NOW }).changed).toBe(false);
  });
});

describe("expireOffer", () => {
  it("marks only the timed-out offer EXPIRED and keeps the rest pending", () => {
    const result = expireOffer(offered(), { hospitalId: "h1", now: NOW + 45_000 });
    expect(result.changed).toBe(true);
    expect(result.request.state).toBe(STATE.OFFERED);
    expect(result.request.offers[0].status).toBe(OFFER_STATUS.EXPIRED);
    expect(result.request.offers[1].status).toBe(OFFER_STATUS.PENDING);
  });

  it("ends in REJECTED_ALL when the last pending offer times out", () => {
    let request = offered();
    for (const hospitalId of ["h1", "h2", "h3"]) {
      request = expireOffer(request, { hospitalId, now: NOW + 45_000 }).request;
    }
    expect(request.state).toBe(STATE.REJECTED_ALL);
    expect(request.offers.every((offer) => offer.status === OFFER_STATUS.EXPIRED)).toBe(
      true,
    );
  });

  it("is a no-op for a hospital that has no pending offer", () => {
    expect(
      expireOffer(offered(), { hospitalId: "h4", now: NOW }).changed,
    ).toBe(false);
  });
});

describe("escalate", () => {
  it("offers the next ranked hospital", () => {
    const result = escalate(offered(), {
      hospitalId: "h4",
      deadlineAt: NOW + 90_000,
      now: NOW,
    });
    expect(result.request.offers).toHaveLength(4);
    expect(result.request.offers[3]).toMatchObject({ hospitalId: "h4", status: "PENDING" });
    expect(result.request.state).toBe(STATE.OFFERED);
  });

  it("does not offer the same hospital twice", () => {
    const result = escalate(offered(), {
      hospitalId: "h2",
      deadlineAt: NOW + 90_000,
      now: NOW,
    });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("ALREADY_OFFERED");
  });
});

describe("lockBed", () => {
  it("locks a pre-accepted request and returns the pool effect", () => {
    const result = lockBed(preAccepted(), { now: NOW });
    expect(result.request.state).toBe(STATE.LOCKED);
    expect(result.effects).toEqual([
      { type: "LOCK_BED", hospitalId: "h1", bedClass: "L2_ICU" },
    ]);
    expect(result.request.lockExpiresAt).toBe(NOW + 75 * 60_000);
  });

  it("is idempotent", () => {
    const first = lockBed(preAccepted(), { now: NOW });
    expect(lockBed(first.request, { now: NOW + 1_000 }).reason).toBe("ALREADY_LOCKED");
  });

  it("refuses to lock straight from OFFERED", () => {
    expect(lockBed(offered(), { now: NOW }).reason).toBe("INVALID_STATE");
  });
});

describe("lockFailed", () => {
  it("excludes the hospital and re-opens the request", () => {
    const result = lockFailed(preAccepted(), { hospitalId: "h1", now: NOW });
    expect(result.request.state).toBe(STATE.OFFERED);
    expect(result.request.acceptedHospitalId).toBeNull();
    expect(result.request.excludedHospitalIds).toEqual(["h1"]);
    expect(result.request.offers).toEqual([]);
    expect(result.request.insideWindowStreak).toBe(0);
    expect(result.effects).toEqual([
      { type: "DESTINATION_CHANGING", hospitalId: "h1" },
    ]);
  });

  it("does not fire from LOCKED", () => {
    expect(lockFailed(locked(), { hospitalId: "h1", now: NOW }).reason).toBe(
      "INVALID_STATE",
    );
  });

  it("cannot fire twice", () => {
    const first = lockFailed(preAccepted(), { hospitalId: "h1", now: NOW });
    expect(lockFailed(first.request, { hospitalId: "h1", now: NOW }).changed).toBe(false);
  });
});

describe("erFull", () => {
  it("releases the lock, bumps the epoch and offers the sister hospital", () => {
    const result = erFull(locked(), {
      hospitalId: "h1",
      sisterHospitalId: "h2",
      deadlineAt: NOW + 90_000,
      now: NOW,
    });
    expect(result.request.state).toBe(STATE.OFFERED);
    expect(result.request.lockEpoch).toBe(1);
    expect(result.request.acceptedHospitalId).toBeNull();
    expect(result.request.excludedHospitalIds).toEqual(["h1"]);
    expect(result.request.offers).toEqual([
      expect.objectContaining({ hospitalId: "h2", status: "PENDING" }),
    ]);
    expect(result.effects).toEqual([
      { type: "RELEASE_BED", hospitalId: "h1", bedClass: "L2_ICU" },
      { type: "ER_FULL", hospitalId: "h1", sisterHospitalId: "h2" },
    ]);
    expect(result.request.erFullAt).toBe(NOW);
  });

  it("does not release a bed that was only pre-accepted", () => {
    const result = erFull(preAccepted(), {
      hospitalId: "h1",
      sisterHospitalId: "h2",
      deadlineAt: NOW + 90_000,
      now: NOW,
    });
    expect(result.effects).toEqual([
      { type: "ER_FULL", hospitalId: "h1", sisterHospitalId: "h2" },
    ]);
  });

  it("refuses a hospital that is not the accepted one", () => {
    expect(
      erFull(locked(), {
        hospitalId: "h2",
        sisterHospitalId: "h3",
        deadlineAt: NOW + 90_000,
        now: NOW,
      }).reason,
    ).toBe("NOT_ACCEPTED");
  });

  it("refuses the same hospital as sister", () => {
    expect(() =>
      erFull(locked(), {
        hospitalId: "h1",
        sisterHospitalId: "h1",
        deadlineAt: NOW + 90_000,
        now: NOW,
      }),
    ).toThrowError(/must differ/);
  });

  it("cannot fire twice: after handoff the request is an offer to the sister", () => {
    const first = erFull(locked(), {
      hospitalId: "h1",
      sisterHospitalId: "h2",
      deadlineAt: NOW + 90_000,
      now: NOW,
    });
    expect(
      erFull(first.request, {
        hospitalId: "h1",
        sisterHospitalId: "h3",
        deadlineAt: NOW + 180_000,
        now: NOW,
      }).changed,
    ).toBe(false);
  });
});

describe("gateScan", () => {
  it("admits the held bed", () => {
    const result = gateScan(locked(), { hospitalId: "h1", now: NOW });
    expect(result.request.state).toBe(STATE.OCCUPIED);
    expect(result.effects).toEqual([
      { type: "OCCUPY_BED", hospitalId: "h1", bedClass: "L2_ICU" },
    ]);
  });

  it("refuses a reused pass", () => {
    const admitted = gateScan(locked(), { hospitalId: "h1", now: NOW }).request;
    expect(gateScan(admitted, { hospitalId: "h1", now: NOW }).reason).toBe(
      "PASS_ALREADY_USED",
    );
  });

  it("refuses another hospital", () => {
    expect(gateScan(locked(), { hospitalId: "h2", now: NOW }).reason).toBe(
      "PASS_WRONG_HOSPITAL",
    );
  });

  it("refuses a pass from an older lock epoch", () => {
    expect(
      gateScan(locked(), { hospitalId: "h1", now: NOW, lockEpoch: 1 }).reason,
    ).toBe("PASS_STALE_EPOCH");
  });

  it("refuses an expired lock", () => {
    const request = locked();
    expect(
      gateScan(request, { hospitalId: "h1", now: request.lockExpiresAt + 1 }).reason,
    ).toBe("PASS_EXPIRED");
  });

  it("refuses when no bed is held", () => {
    expect(gateScan(preAccepted(), { hospitalId: "h1", now: NOW }).reason).toBe(
      "NOT_LOCKED",
    );
  });
});

describe("release", () => {
  it("ends as EXPIRED and frees the bed", () => {
    const result = release(locked(), { now: NOW });
    expect(result.request.state).toBe(STATE.EXPIRED);
    expect(result.effects).toEqual([
      { type: "RELEASE_BED", hospitalId: "h1", bedClass: "L2_ICU" },
    ]);
  });

  it("can end as DIVERTED", () => {
    expect(release(locked(), { reason: STATE.DIVERTED, now: NOW }).request.state).toBe(
      STATE.DIVERTED,
    );
  });

  it("is idempotent because the request is no longer LOCKED", () => {
    const first = release(locked(), { now: NOW });
    expect(release(first.request, { now: NOW + 1_000 }).changed).toBe(false);
  });

  it("refuses an unknown reason", () => {
    expect(() => release(locked(), { reason: "LOST", now: NOW })).toThrowError(
      /EXPIRED or DIVERTED/,
    );
  });
});

describe("cancel", () => {
  it("cancels an offered request without touching a bed", () => {
    const result = cancel(offered(), { now: NOW });
    expect(result.request.state).toBe(STATE.CANCELLED);
    expect(result.effects).toEqual([]);
    expect(
      result.request.offers.every((offer) => offer.status === OFFER_STATUS.CANCELLED),
    ).toBe(true);
  });

  it("releases a held bed when cancelling a locked request", () => {
    const result = cancel(locked(), { now: NOW });
    expect(result.request.state).toBe(STATE.CANCELLED);
    expect(result.effects).toEqual([
      { type: "RELEASE_BED", hospitalId: "h1", bedClass: "L2_ICU" },
    ]);
  });

  it("is idempotent after any final state", () => {
    const cancelled = cancel(offered(), { now: NOW }).request;
    expect(cancel(cancelled, { now: NOW }).reason).toBe("FINAL");
  });
});

describe("recordPing and lock hysteresis", () => {
  const hospital = { id: "h1", coordinates: { lat: 0, lng: 0 } };
  const inside = (ts) => ({ lat: 0.05, lng: 0, ts });
  const outside = (ts) => ({ lat: 0.9, lng: 0, ts });

  it("tracks a ping and computes the ETA without locking while OFFERED", () => {
    const result = recordPing(offered(), inside(NOW), { hospital });
    expect(result.request.state).toBe(STATE.OFFERED);
    expect(result.request.validPings).toBe(1);
    expect(result.request.etaMin).toBeGreaterThan(0);
    expect(result.effects).toEqual([]);
  });

  it("needs two consecutive inside pings to lock", () => {
    const first = recordPing(preAccepted(), inside(NOW), { hospital });
    expect(first.request.state).toBe(STATE.PRE_ACCEPTED);
    expect(first.request.insideWindowStreak).toBe(1);

    const second = recordPing(first.request, inside(NOW + 15_000), { hospital });
    expect(second.request.state).toBe(STATE.LOCKED);
    expect(second.effects).toEqual([
      { type: "LOCK_BED", hospitalId: "h1", bedClass: "L2_ICU" },
    ]);
  });

  it("does not lock on one noisy inside ping", () => {
    const HOUR = 3_600_000;
    const insidePing = recordPing(preAccepted(), inside(NOW), { hospital });
    const away = recordPing(insidePing.request, outside(NOW + 2 * HOUR), { hospital });
    expect(away.request.state).toBe(STATE.PRE_ACCEPTED);
    expect(away.request.insideWindowStreak).toBe(0);

    const insideAgain = recordPing(away.request, inside(NOW + 4 * HOUR), { hospital });
    expect(insideAgain.request.state).toBe(STATE.PRE_ACCEPTED);
    expect(insideAgain.request.insideWindowStreak).toBe(1);
  });

  it("flags a jump and leaves the trusted position and ETA alone", () => {
    const first = recordPing(offered(), { lat: 0, lng: 0, ts: NOW }, { hospital });
    const jump = recordPing(
      first.request,
      { lat: 0.9, lng: 0, ts: NOW + 15_000 },
      { hospital },
    );
    expect(jump.changed).toBe(true);
    expect(jump.request.anomalyFlag).toBe(true);
    expect(jump.request.lastPing).toEqual({ lat: 0, lng: 0, ts: NOW });
    expect(jump.request.etaMin).toBe(first.request.etaMin);
  });

  it("never unlocks when the ambulance drifts away", () => {
    const first = recordPing(preAccepted(), inside(NOW), { hospital });
    const second = recordPing(first.request, inside(NOW + 15_000), { hospital });
    const lockedRequest = second.request;
    const deadline = lockedRequest.lockExpiresAt;

    const drift = recordPing(lockedRequest, outside(NOW + 30_000), { hospital });
    expect(drift.request.state).toBe(STATE.LOCKED);
    expect(drift.request.lockExpiresAt).toBe(deadline);
  });

  it("extends the lock while pings show progress", () => {
    const first = recordPing(preAccepted(), inside(NOW), { hospital });
    const second = recordPing(first.request, inside(NOW + 15_000), { hospital });
    const lockedRequest = second.request;
    const before = lockedRequest.lockExpiresAt;

    const closer = recordPing(
      lockedRequest,
      { lat: 0.03, lng: 0, ts: NOW + 15_000 + 5 * 60_000 },
      { hospital },
    );
    expect(closer.request.state).toBe(STATE.LOCKED);
    expect(closer.request.lockExpiresAt).toBeGreaterThan(before);
  });

  it("extends the lock when stuck stationary in traffic while live pings continue", () => {
    const first = recordPing(preAccepted(), inside(NOW), { hospital });
    const second = recordPing(first.request, inside(NOW + 15_000), { hospital });
    const lockedRequest = second.request;
    const before = lockedRequest.lockExpiresAt;

    // 5 minutes later at the exact same position (gridlocked in traffic).
    const trafficHold = recordPing(
      lockedRequest,
      inside(NOW + 5 * 60_000),
      { hospital },
    );
    expect(trafficHold.request.state).toBe(STATE.LOCKED);
    expect(trafficHold.request.lockExpiresAt).toBeGreaterThan(before);
    expect(trafficHold.request.divertSince).toBeNull();
  });

  it("ignores pings once the request is final", () => {
    const done = { ...offered(), state: STATE.CANCELLED };
    expect(recordPing(done, inside(NOW), { hospital }).changed).toBe(false);
  });

  it("rejects an out-of-order ping", () => {
    const first = recordPing(offered(), inside(NOW), { hospital });
    const older = recordPing(first.request, inside(NOW - 1), { hospital });
    expect(older.changed).toBe(false);
    expect(older.reason).toBe("OUT_OF_ORDER");
  });

  it("starts the divert clock on a locked ping moving away and clears it on progress", () => {
    const first = recordPing(preAccepted(), inside(NOW), { hospital });
    const second = recordPing(first.request, inside(NOW + 15_000), { hospital });
    const lockedRequest = { ...second.request, silentPromptAt: NOW, divertPromptAt: NOW };

    const away = recordPing(
      lockedRequest,
      { lat: 0.06, lng: 0, ts: NOW + 75_000 },
      { hospital },
    );
    expect(away.request.state).toBe(STATE.LOCKED);
    expect(away.request.divertSince).toBe(NOW + 75_000);
    expect(away.request.divertPromptAt).toBeNull();
    expect(away.request.silentPromptAt).toBeNull();

    const closer = recordPing(
      away.request,
      { lat: 0.055, lng: 0, ts: NOW + 135_000 },
      { hospital },
    );
    expect(closer.request.divertSince).toBeNull();
    expect(closer.request.divertPromptAt).toBeNull();
  });
});

describe("state helpers", () => {
  it("knows which states are final and which are active", () => {
    expect(isFinal(STATE.OCCUPIED)).toBe(true);
    expect(isFinal(STATE.LOCKED)).toBe(false);
    expect(isActive(STATE.LOCKED)).toBe(true);
    expect(isActive(STATE.EXPIRED)).toBe(false);
  });
});

describe("giveUp", () => {
  it("ends a request that never had a candidate as REJECTED_ALL", () => {
    const result = giveUp(base(), { now: NOW });
    expect(result.changed).toBe(true);
    expect(result.request.state).toBe(STATE.REJECTED_ALL);
    expect(result.effects).toEqual([]);
    expect(result.reason).toBe("REJECTED_ALL");
  });

  it("withdraws every pending offer", () => {
    const result = giveUp(offered(), { now: NOW + 1000 });
    expect(result.request.state).toBe(STATE.REJECTED_ALL);
    expect(result.request.offers.every((offer) => offer.status !== "PENDING")).toBe(
      true,
    );
  });

  it("is a no-op for a final request and refuses other live states", () => {
    const cancelled = { ...offered(), state: STATE.CANCELLED };
    expect(giveUp(cancelled, { now: NOW }).changed).toBe(false);
    expect(giveUp(preAccepted(), { now: NOW }).changed).toBe(false);
  });
});
