import { describe, expect, it } from "vitest";
import request from "supertest";

import { createNotifier, templates } from "../src/services/notifier.js";
import { createWatchdog } from "../src/services/watchdog.js";
import { MINUTE } from "./helpers/domain.js";
import { createFixture } from "./helpers/api.js";

/**
 * The watchdog's acceptance tests (AGENT.md §9, §19): ACK escalation, one
 * silence prompt, the four auto-release conditions, lock expiry and the divert
 * prompt. Every test advances the injected clock instead of sleeping.
 */

const acceptAt = (fixture, id, hospitalId) =>
  request(fixture.app)
    .post(`/api/hospital/offers/${id}/accept`)
    .set(fixture.asHospital(hospitalId));

const ping = (fixture, id, body, vehicleReg = "WB-01") =>
  request(fixture.app)
    .post(`/api/requests/${id}/ping`)
    .set(fixture.asAmbulance(vehicleReg))
    .send(body);

async function lockAtH1(fixture) {
  const created = await fixture.createRequest("WB-01");
  const id = created.body.request.id;
  const accepted = await acceptAt(fixture, id, "h1");
  expect(accepted.status).toBe(200);
  expect(accepted.body.request.state).toBe("LOCKED");
  return id;
}

/**
 * Locks at h1, then moves 24 km away in nine minutes (163 km/h, under the jump
 * guard). The ETA is now about 26 minutes, deliberately above ETA_CLOSE_MIN so
 * the silence auto-release rules can be exercised.
 */
async function lockAndMoveFar(fixture) {
  const id = await lockAtH1(fixture);
  fixture.advance(9 * MINUTE);
  const moved = await ping(fixture, id, { lat: 0, lng: -0.2 });
  expect(moved.status).toBe(200);
  expect(moved.body.request.state).toBe("LOCKED");
  expect(moved.body.request.etaMin).toBeGreaterThan(20);
  return id;
}

function makeWatchdog(fixture) {
  const notifier = createNotifier({ clock: fixture.now });
  const watchdog = createWatchdog({
    store: fixture.store,
    config: fixture.config,
    clock: fixture.now,
    notifier,
  });
  return { watchdog, notifier };
}

function watchdogAudits(fixture, reasonCode) {
  return fixture.store.audit
    .all()
    .filter((event) => event.reasonCode === reasonCode);
}

describe("ACK SLA escalation", () => {
  it("expires unanswered offers and offers the next ranked hospital", async () => {
    const fixture = createFixture();
    const { watchdog } = makeWatchdog(fixture);
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    fixture.advance(46_000);
    await watchdog.tick();

    const afterFirst = fixture.store.request(id);
    expect(afterFirst.state).toBe("OFFERED");
    expect(
      afterFirst.offers.find((offer) => offer.hospitalId === "h1").status,
    ).toBe("EXPIRED");
    expect(
      afterFirst.offers.find((offer) => offer.hospitalId === "h4").status,
    ).toBe("PENDING");
    expect(watchdogAudits(fixture, "OFFER_EXPIRED")).toHaveLength(3);

    // The replacement offer has its own 45 second window. Once that also
    // expires there is nowhere left to go.
    fixture.advance(46_000);
    await watchdog.tick();
    expect(fixture.store.request(id).state).toBe("REJECTED_ALL");
    expect(watchdogAudits(fixture, "OFFER_EXPIRED")).toHaveLength(4);
  });

  it("does nothing while the offer is still inside its window", async () => {
    const fixture = createFixture();
    const { watchdog } = makeWatchdog(fixture);
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    fixture.advance(44_000);
    await watchdog.tick();

    const current = fixture.store.request(id);
    expect(current.state).toBe("OFFERED");
    expect(current.offers.every((offer) => offer.status === "PENDING")).toBe(true);
    expect(watchdogAudits(fixture, "OFFER_EXPIRED")).toHaveLength(0);
  });
});

describe("the silent ambulance rule", () => {
  it("prompts exactly once and sends one mock SMS", async () => {
    const fixture = createFixture();
    const id = await lockAtH1(fixture);
    const { watchdog, notifier } = makeWatchdog(fixture);

    fixture.advance(4 * MINUTE);
    await watchdog.tick();

    const requestAfterPrompt = fixture.store.request(id);
    expect(requestAfterPrompt.state).toBe("LOCKED");
    expect(requestAfterPrompt.silentPromptAt).toBe(fixture.now());
    expect(watchdogAudits(fixture, "SILENT_PROMPT")).toHaveLength(1);
    expect(notifier.outbox()).toHaveLength(1);
    expect(notifier.outbox()[0].text).toBe(templates.silentPrompt);

    await watchdog.tick();
    expect(watchdogAudits(fixture, "SILENT_PROMPT")).toHaveLength(1);
    expect(notifier.outbox()).toHaveLength(1);
  });

  it("auto-releases only when all four conditions hold", async () => {
    const fixture = createFixture();
    const id = await lockAndMoveFar(fixture);
    const { watchdog, notifier } = makeWatchdog(fixture);

    fixture.advance(11 * MINUTE);
    await watchdog.tick();

    const released = fixture.store.request(id);
    expect(released.state).toBe("EXPIRED");
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(0);
    expect(watchdogAudits(fixture, "AUTO_RELEASE")).toHaveLength(1);
    expect(notifier.outbox().some((message) => message.text === templates.autoRelease)).toBe(
      true,
    );
  });

  it("never auto-releases at or under ETA_CLOSE_MIN", async () => {
    const fixture = createFixture();
    const id = await lockAtH1(fixture);
    const { watchdog } = makeWatchdog(fixture);

    expect(fixture.store.request(id).etaMin).toBeLessThanOrEqual(
      fixture.config.ETA_CLOSE_MIN,
    );
    fixture.advance(11 * MINUTE);
    await watchdog.tick();

    expect(fixture.store.request(id).state).toBe("LOCKED");
    expect(watchdogAudits(fixture, "AUTO_RELEASE")).toHaveLength(0);
  });

  it("does not auto-release when the hospital confirmed Keep lock", async () => {
    const fixture = createFixture();
    const id = await lockAndMoveFar(fixture);
    const { watchdog } = makeWatchdog(fixture);

    await request(fixture.app)
      .post(`/api/hospital/requests/${id}/keep-lock`)
      .set(fixture.asHospital("h1"))
      .expect(200);

    fixture.advance(11 * MINUTE);
    await watchdog.tick();

    expect(fixture.store.request(id).state).toBe("LOCKED");
    expect(watchdogAudits(fixture, "AUTO_RELEASE")).toHaveLength(0);
  });

  it("does not auto-release when the GPS anomaly flag is set", async () => {
    const fixture = createFixture();
    const id = await lockAndMoveFar(fixture);
    const { watchdog } = makeWatchdog(fixture);

    fixture.advance(30_000);
    const jumped = await ping(fixture, id, { lat: 0.9, lng: 0 });
    expect(jumped.status).toBe(200);
    expect(jumped.body.request.anomalyFlag).toBe(true);

    fixture.advance(11 * MINUTE);
    await watchdog.tick();

    expect(fixture.store.request(id).state).toBe("LOCKED");
    expect(watchdogAudits(fixture, "AUTO_RELEASE")).toHaveLength(0);
  });

  it("does not auto-release before RELEASE_MIN has passed", async () => {
    const fixture = createFixture();
    const id = await lockAndMoveFar(fixture);
    const { watchdog } = makeWatchdog(fixture);

    fixture.advance(9 * MINUTE);
    await watchdog.tick();

    expect(fixture.store.request(id).state).toBe("LOCKED");
    expect(watchdogAudits(fixture, "AUTO_RELEASE")).toHaveLength(0);
  });
});

describe("divert prompt", () => {
  it("prompts after DIVERT_MIN of moving away, without waiting for silence", async () => {
    const fixture = createFixture();
    const id = await lockAtH1(fixture);
    const { watchdog, notifier } = makeWatchdog(fixture);

    for (let minute = 1; minute <= 7; minute += 1) {
      fixture.advance(MINUTE);
      const moved = await ping(fixture, id, { lat: 0, lng: -0.02 * minute });
      expect(moved.status).toBe(200);
    }

    const beforeTick = fixture.store.request(id);
    expect(beforeTick.state).toBe("LOCKED");
    // The first moving ping only establishes a baseline; the clock starts on
    // the next one, which is five minutes before the tick.
    expect(beforeTick.divertSince).toBe(fixture.now() - 5 * MINUTE);

    await watchdog.tick();

    expect(fixture.store.request(id).state).toBe("LOCKED");
    expect(watchdogAudits(fixture, "DIVERT_PROMPT")).toHaveLength(1);
    expect(
      notifier.outbox().some((message) => message.text === templates.divertPrompt),
    ).toBe(true);

    await watchdog.tick();
    expect(watchdogAudits(fixture, "DIVERT_PROMPT")).toHaveLength(1);
  });
});

describe("lock expiry", () => {
  it("releases an expired lock when the ambulance is still far away", async () => {
    const fixture = createFixture();
    const id = await lockAndMoveFar(fixture);
    const { watchdog } = makeWatchdog(fixture);

    await fixture.store.transact((tx) => {
      const current = tx.request(id);
      tx.saveRequest({ ...current, lockExpiresAt: fixture.now() - 1 });
    });

    await watchdog.tick();

    expect(fixture.store.request(id).state).toBe("EXPIRED");
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(0);
    expect(watchdogAudits(fixture, "LOCK_EXPIRED")).toHaveLength(1);
  });

  it("keeps an expired lock when the hospital pressed Keep lock", async () => {
    const fixture = createFixture();
    const id = await lockAndMoveFar(fixture);
    const { watchdog } = makeWatchdog(fixture);

    await request(fixture.app)
      .post(`/api/hospital/requests/${id}/keep-lock`)
      .set(fixture.asHospital("h1"))
      .expect(200);

    await fixture.store.transact((tx) => {
      const current = tx.request(id);
      tx.saveRequest({ ...current, lockExpiresAt: fixture.now() - 1 });
    });

    await watchdog.tick();

    expect(fixture.store.request(id).state).toBe("LOCKED");
    expect(watchdogAudits(fixture, "LOCK_EXPIRED")).toHaveLength(0);
  });
});
