import { describe, expect, it } from "vitest";
import request from "supertest";

import { createFixture } from "./helpers/api.js";

const idempotencyKey = "create-request-0001";

describe("POST /api/requests", () => {
  it("creates a request and fans out to the top three hospitals", async () => {
    const fixture = createFixture();
    const response = await fixture.createRequest("WB-01");

    expect(response.status).toBe(201);
    expect(response.body.request).toMatchObject({
      vehicleReg: "WB-01",
      bedClass: "L3_VENT",
      state: "OFFERED",
      acceptedHospitalId: null,
      pass: null,
    });
    expect(response.body.request.offers).toHaveLength(3);
    expect(response.body.request.offers.map((offer) => offer.hospitalId)).toEqual([
      "h1",
      "h2",
      "h3",
    ]);
    expect(response.body.candidates).toHaveLength(4);
    expect(response.body.candidates[0].hospitalId).toBe("h1");
    expect(response.body.request.lastPing).toMatchObject({ lat: 0, lng: 0 });

    const reasons = fixture.store.audit
      .all()
      .filter((event) => event.type === "REQUEST" || event.type === "OFFER")
      .map((event) => event.reasonCode);
    expect(reasons).toEqual([
      "REQUEST_CREATED",
      "OFFER_SENT",
      "OFFER_SENT",
      "OFFER_SENT",
    ]);
  });

  it("is idempotent for a repeated key and refuses a second active request", async () => {
    const fixture = createFixture();
    const first = await fixture.createRequest("WB-01", { idempotencyKey });
    expect(first.status).toBe(201);

    const replay = await fixture.createRequest("WB-01", { idempotencyKey });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.request.id).toBe(first.body.request.id);

    const second = await fixture.createRequest("WB-01", {
      idempotencyKey: "create-request-0002",
    });
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: "ACTIVE_REQUEST_EXISTS" });

    expect(
      fixture.store.audit.all().filter((event) => event.reasonCode === "REQUEST_CREATED"),
    ).toHaveLength(1);
  });

  it("works without a first GPS", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .post("/api/requests")
      .set(fixture.asAmbulance("WB-01"))
      .send({ bedClass: "L2_ICU" });

    expect(response.status).toBe(201);
    expect(response.body.request.lastPing).toBeNull();
    expect(response.body.request.etaMin).toBeNull();
    expect(response.body.request.offers).toHaveLength(3);
  });

  it("validates the body and rejects unknown fields", async () => {
    const fixture = createFixture();
    const auth = fixture.asAmbulance("WB-01");

    const badClass = await request(fixture.app)
      .post("/api/requests")
      .set(auth)
      .send({ bedClass: "WARD" });
    expect(badClass.status).toBe(400);
    expect(badClass.body.error).toBe("VALIDATION_FAILED");

    const badGps = await request(fixture.app)
      .post("/api/requests")
      .set(auth)
      .send({ bedClass: "L2_ICU", gps: { lat: 100, lng: 0 } });
    expect(badGps.status).toBe(400);

    const extra = await request(fixture.app)
      .post("/api/requests")
      .set(auth)
      .send({ bedClass: "L2_ICU", patientName: "Asha" });
    expect(extra.status).toBe(400);
    expect(JSON.stringify(extra.body)).not.toContain("Asha");
  });

  it("rate limits creation per vehicle", async () => {
    const fixture = createFixture();
    const auth = fixture.asAmbulance("WB-01");

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await request(fixture.app)
        .post("/api/requests")
        .set(auth)
        .send({ bedClass: "L2_ICU" });
      expect(response.status).toBe(attempt === 0 ? 201 : 409);
    }

    const limited = await request(fixture.app)
      .post("/api/requests")
      .set(auth)
      .send({ bedClass: "L2_ICU" });
    expect(limited.status).toBe(429);

    fixture.advance(60_001);
    const recovered = await request(fixture.app)
      .post("/api/requests")
      .set(auth)
      .send({ bedClass: "L2_ICU" });
    expect(recovered.status).toBe(409);
  });
});

describe("request ownership", () => {
  it("lets only the owning vehicle read, ping or cancel", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    expect(
      (await request(fixture.app).get(`/api/requests/${id}`).set(fixture.asAmbulance("WB-01")))
        .status,
    ).toBe(200);

    const other = fixture.asAmbulance("WB-02");
    expect((await request(fixture.app).get(`/api/requests/${id}`).set(other)).status).toBe(403);
    expect(
      (
        await request(fixture.app)
          .post(`/api/requests/${id}/ping`)
          .set(other)
          .send({ lat: 0, lng: 0 })
      ).status,
    ).toBe(403);
    expect(
      (await request(fixture.app).post(`/api/requests/${id}/cancel`).set(other)).status,
    ).toBe(403);
  });

  it("answers REQUEST_NOT_FOUND for an unknown id", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .get("/api/requests/nope")
      .set(fixture.asAmbulance("WB-01"));
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "REQUEST_NOT_FOUND" });
  });
});

describe("POST /api/requests/:id/ping", () => {
  it("tracks the ambulance and extends a lock with a pass", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const accepted = await request(fixture.app)
      .post(`/api/hospital/offers/${id}/accept`)
      .set(fixture.asHospital("h1"));
    expect(accepted.status).toBe(200);
    expect(accepted.body.locked).toBe(true);
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(1);

    const before = accepted.body.request.lockExpiresAt;
    fixture.advance(15_000);
    await request(fixture.app)
      .post(`/api/requests/${id}/ping`)
      .set(fixture.asAmbulance("WB-01"))
      .send({ lat: 0, lng: 0.002, ts: fixture.now() });

    fixture.advance(60_000);
    const ping = await request(fixture.app)
      .post(`/api/requests/${id}/ping`)
      .set(fixture.asAmbulance("WB-01"))
      .send({ lat: 0, lng: 0.005, ts: fixture.now() });

    expect(ping.status).toBe(200);
    expect(ping.body.request.state).toBe("LOCKED");
    expect(ping.body.request.lastPing.lat).toBe(0);
    expect(ping.body.request.pass).toEqual(expect.any(String));
    expect(ping.body.request.etaMin).toBeLessThan(accepted.body.request.etaMin);
    expect(Date.parse(ping.body.request.lockExpiresAt)).toBeGreaterThanOrEqual(
      Date.parse(before),
    );
  });

  it("flags a GPS jump without moving the ambulance", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    fixture.advance(15_000);
    const ping = await request(fixture.app)
      .post(`/api/requests/${id}/ping`)
      .set(fixture.asAmbulance("WB-01"))
      .send({ lat: 0, lng: 10, ts: fixture.now() });

    expect(ping.status).toBe(200);
    expect(ping.body.request.anomalyFlag).toBe(true);
    expect(ping.body.request.lastPing.lng).toBe(0);
  });

  it("refuses a ping timestamp too far from server time", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const response = await request(fixture.app)
      .post(`/api/requests/${id}/ping`)
      .set(fixture.asAmbulance("WB-01"))
      .send({ lat: 0, lng: 0, ts: fixture.now() - 60 * 60_000 });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "INVALID_TIME" });
  });
});

describe("POST /api/requests/:id/cancel", () => {
  it("cancels an offered request without touching a pool", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const response = await request(fixture.app)
      .post(`/api/requests/${id}/cancel`)
      .set(fixture.asAmbulance("WB-01"));

    expect(response.status).toBe(200);
    expect(response.body.request.state).toBe("CANCELLED");
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(0);
  });

  it("releases the bed when a locked request is cancelled", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await request(fixture.app)
      .post(`/api/hospital/offers/${id}/accept`)
      .set(fixture.asHospital("h1"));
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(1);

    const response = await request(fixture.app)
      .post(`/api/requests/${id}/cancel`)
      .set(fixture.asAmbulance("WB-01"));

    expect(response.status).toBe(200);
    expect(response.body.request.state).toBe("CANCELLED");
    expect(fixture.store.pool("h1", "L3_VENT").locked).toBe(0);
  });

  it("clears the ambulance resync state", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const before = await request(fixture.app)
      .get("/api/state")
      .set(fixture.asAmbulance("WB-01"));
    expect(before.body.request.id).toBe(id);
    // The pass map needs names and pins, never bed counts (AGENT.md §12).
    expect(before.body.hospitals).toEqual(
      expect.arrayContaining([
        {
          id: "h1",
          name: "Ruby Hall",
          coordinates: { lat: 0, lng: 0.02 },
        },
      ]),
    );
    expect(before.body.hospitals[0].pools).toBeUndefined();

    await request(fixture.app)
      .post(`/api/requests/${id}/cancel`)
      .set(fixture.asAmbulance("WB-01"));

    const after = await request(fixture.app)
      .get("/api/state")
      .set(fixture.asAmbulance("WB-01"));
    expect(after.body.request).toBeNull();
  });
});
