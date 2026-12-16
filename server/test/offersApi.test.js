import { describe, expect, it } from "vitest";
import request from "supertest";

import { createFixture, makeHospitals } from "./helpers/api.js";

const accept = (fixture, id, hospitalId) =>
  request(fixture.app)
    .post(`/api/hospital/offers/${id}/accept`)
    .set(fixture.asHospital(hospitalId));

const reject = (fixture, id, hospitalId) =>
  request(fixture.app)
    .post(`/api/hospital/offers/${id}/reject`)
    .set(fixture.asHospital(hospitalId));

describe("hospital offers", () => {
  it("lists only the offers addressed to the hospital", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");

    const h1 = await request(fixture.app)
      .get("/api/hospital/offers")
      .set(fixture.asHospital("h1"));
    expect(h1.status).toBe(200);
    expect(h1.body.offers).toHaveLength(1);
    expect(h1.body.offers[0].id).toBe(created.body.request.id);
    expect(h1.body.offers[0].etaMin).toBeGreaterThan(0);
    expect(h1.body.hospital.pools.L3_VENT.vacant).toBe(2);

    const h4 = await request(fixture.app)
      .get("/api/hospital/offers")
      .set(fixture.asHospital("h4"));
    expect(h4.body.offers).toHaveLength(0);
  });

  it("locks the bed when the ETA is inside the window", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const response = await accept(fixture, id, "h1");
    expect(response.status).toBe(200);
    expect(response.body.locked).toBe(true);
    expect(response.body.request).toMatchObject({
      state: "LOCKED",
      acceptedHospitalId: "h1",
      etaMin: expect.any(Number),
    });
    expect(response.body.request.offers[0].status).toBe("ACCEPTED");
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(1);
  });

  it("refuses an accept after the ACK SLA", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    fixture.advance(46_000);
    const response = await accept(fixture, id, "h1");
    expect(response.status).toBe(410);
    expect(response.body).toEqual({ error: "OFFER_EXPIRED" });
    expect(fixture.store.request(id).state).toBe("OFFERED");
  });

  it("pre-accepts without holding a bed when the ETA is outside the window", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const response = await accept(fixture, id, "h2");
    expect(response.status).toBe(200);
    expect(response.body.locked).toBe(false);
    expect(response.body.request.state).toBe("PRE_ACCEPTED");
    expect(response.body.request.acceptedHospitalId).toBe("h2");
    expect(fixture.store.pool("h2", "L3_VENT").locked).toBe(0);
  });

  it("is idempotent when the same hospital accepts again", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    await accept(fixture, id, "h1");
    const again = await accept(fixture, id, "h1");

    expect(again.status).toBe(200);
    expect(again.body.locked).toBe(true);
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(1);
    expect(
      fixture.store.audit.all().filter((event) => event.reasonCode === "OFFER_ACCEPTED"),
    ).toHaveLength(1);
  });

  it("refuses an offer that was not addressed to the hospital", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const response = await accept(fixture, created.body.request.id, "h4");
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "FORBIDDEN_HOSPITAL" });
  });

  it("re-offers when the bed disappears at the moment of locking", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    await request(fixture.app)
      .post("/api/hospital/pools/L3_VENT/set")
      .set(fixture.asHospital("h1"))
      .send({ capacity: 0, occupied: 0 });

    const response = await accept(fixture, id, "h1");
    expect(response.status).toBe(200);
    expect(response.body.lockFailed).toBe(true);
    expect(response.body.locked).toBe(false);
    expect(response.body.request).toMatchObject({
      state: "OFFERED",
      acceptedHospitalId: null,
      excludedHospitalIds: ["h1"],
    });
    expect(
      fixture.store
        .request(id)
        .offers.map((offer) => offer.hospitalId),
    ).toEqual(["h2", "h3", "h4"]);
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(0);

    const reasons = fixture.store.audit.all().map((event) => event.reasonCode);
    expect(reasons).toContain("LOCK_FAILED");
  });
});

describe("rejecting offers", () => {
  it("passes the request to the next hospital and ends REJECTED_ALL", async () => {
    const fixture = createFixture({ hospitals: makeHospitals().slice(0, 3) });
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const first = await reject(fixture, id, "h3");
    expect(first.status).toBe(200);
    expect(first.body.request.state).toBe("OFFERED");
    expect(first.body.request.offers[0].status).toBe("REJECTED");

    const second = await reject(fixture, id, "h2");
    expect(second.body.request.state).toBe("OFFERED");

    const third = await reject(fixture, id, "h1");
    expect(third.status).toBe(200);
    expect(third.body.request.state).toBe("REJECTED_ALL");

    const reasons = fixture.store.audit.all().map((event) => event.reasonCode);
    expect(reasons.filter((reason) => reason === "OFFER_REJECTED")).toHaveLength(3);
    expect(reasons).toContain("REJECTED_ALL");
  });

  it("refuses a rejection from a hospital without a pending offer", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const response = await reject(fixture, created.body.request.id, "h4");
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "FORBIDDEN_HOSPITAL" });
  });
});

describe("ER Full handoff", () => {
  it("releases the lock and offers the sister hospital in one transaction", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await accept(fixture, id, "h1");
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(1);

    const response = await request(fixture.app)
      .post(`/api/hospital/requests/${id}/er-full`)
      .set(fixture.asHospital("h1"))
      .send({ sisterHospitalId: "h2" });

    expect(response.status).toBe(200);
    expect(response.body.request).toMatchObject({
      state: "OFFERED",
      acceptedHospitalId: null,
      lockEpoch: 1,
      erFullAt: expect.any(String),
    });
    expect(
      fixture.store
        .request(id)
        .offers.map((offer) => offer.hospitalId),
    ).toEqual(["h2"]);
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(0);

    const handedOff = await request(fixture.app)
      .post(`/api/hospital/offers/${id}/accept`)
      .set(fixture.asHospital("h2"));
    expect(handedOff.status).toBe(200);
    expect(handedOff.body.request.acceptedHospitalId).toBe("h2");
  });

  it("refuses a handoff from another hospital and an unknown sister", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await accept(fixture, id, "h1");

    const wrongHospital = await request(fixture.app)
      .post(`/api/hospital/requests/${id}/er-full`)
      .set(fixture.asHospital("h2"))
      .send({ sisterHospitalId: "h3" });
    expect(wrongHospital.status).toBe(403);
    expect(wrongHospital.body).toEqual({ error: "FORBIDDEN_HOSPITAL" });

    const unknownSister = await request(fixture.app)
      .post(`/api/hospital/requests/${id}/er-full`)
      .set(fixture.asHospital("h1"))
      .send({ sisterHospitalId: "ghost" });
    expect(unknownSister.status).toBe(404);
    expect(unknownSister.body).toEqual({ error: "UNKNOWN_HOSPITAL" });
  });
});

describe("watchdog answers and release", () => {
  it("records Keep lock and then releases the bed", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await accept(fixture, id, "h1");

    const kept = await request(fixture.app)
      .post(`/api/hospital/requests/${id}/keep-lock`)
      .set(fixture.asHospital("h1"));
    expect(kept.status).toBe(200);
    expect(kept.body.request.keepLockConfirmed).toBe(true);

    const released = await request(fixture.app)
      .post(`/api/hospital/requests/${id}/release`)
      .set(fixture.asHospital("h1"));
    expect(released.status).toBe(200);
    expect(released.body.request.state).toBe("EXPIRED");
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(0);

    const reasons = fixture.store.audit.all().map((event) => event.reasonCode);
    expect(reasons).toContain("KEEP_LOCK");
    expect(reasons).toContain("REQUEST_EXPIRED");
  });

  it("refuses watchdog actions on a request that is not locked", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const response = await request(fixture.app)
      .post(`/api/hospital/requests/${created.body.request.id}/keep-lock`)
      .set(fixture.asHospital("h1"));
    expect(response.status).toBe(403);
  });
});

describe("gate scan", () => {
  it("admits the patient once and refuses a replay", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await accept(fixture, id, "h1");

    const passResponse = await request(fixture.app)
      .get(`/api/requests/${id}`)
      .set(fixture.asAmbulance("WB-01"));
    const pass = passResponse.body.request.pass;
    expect(pass).toEqual(expect.any(String));

    const scan = await request(fixture.app)
      .post("/api/gate/scan")
      .set(fixture.asHospital("h1"))
      .send({ pass });
    expect(scan.status).toBe(200);
    expect(scan.body.request.state).toBe("OCCUPIED");
    expect(fixture.store.pool("h1", "L3_VENT")).toMatchObject({
      locked: 0,
      occupied: 1,
    });

    const replay = await request(fixture.app)
      .post("/api/gate/scan")
      .set(fixture.asHospital("h1"))
      .send({ pass });
    expect(replay.status).toBe(410);
    expect(replay.body).toEqual({ error: "PASS_ALREADY_USED" });
  });

  it("refuses a pass at the wrong hospital and a forged pass", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await accept(fixture, id, "h1");

    const pass = (
      await request(fixture.app)
        .get(`/api/requests/${id}`)
        .set(fixture.asAmbulance("WB-01"))
    ).body.request.pass;

    const wrongHospital = await request(fixture.app)
      .post("/api/gate/scan")
      .set(fixture.asHospital("h2"))
      .send({ pass });
    expect(wrongHospital.status).toBe(403);
    expect(wrongHospital.body).toEqual({ error: "PASS_WRONG_HOSPITAL" });

    const forged = await request(fixture.app)
      .post("/api/gate/scan")
      .set(fixture.asHospital("h1"))
      .send({ pass: `${pass.slice(0, -2)}xx` });
    expect(forged.status).toBe(403);
    expect(forged.body).toEqual({ error: "PASS_INVALID" });
  });
});
