import { describe, expect, it } from "vitest";
import request from "supertest";

import { createFixture, makeHospitals } from "./helpers/api.js";

describe("GET /api/admin/overview", () => {
  it("shows hospitals and live ambulances without clinical detail", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01", {
      unverifiedVitals: { spo2: 88, bp: "90/60" },
    });
    expect(created.status).toBe(201);

    const response = await request(fixture.app)
      .get("/api/admin/overview")
      .set(fixture.asAdmin());

    expect(response.status).toBe(200);
    expect(response.body.role).toBe("ADMIN");
    expect(response.body.hospitals).toHaveLength(4);
    expect(response.body.hospitals[0]).toHaveProperty("pools.L3_VENT.freshness");
    expect(response.body.ambulances).toHaveLength(1);
    expect(response.body.ambulances[0]).toMatchObject({
      vehicleReg: "WB-01",
      unverifiedVitals: null,
      photoRef: null,
    });
    expect(JSON.stringify(response.body)).not.toContain("90/60");
  });
});

describe("GET /api/admin/alerts", () => {
  it("derives a stale-count alert and clears it after verification", async () => {
    const fixture = createFixture();
    fixture.advance(400 * 60_000);

    const stale = await request(fixture.app)
      .get("/api/admin/alerts")
      .set(fixture.asAdmin());
    expect(stale.status).toBe(200);
    expect(stale.body.alerts.some((alert) => alert.type === "STALE_COUNT")).toBe(true);
    expect(stale.body.alerts[0].at).toEqual(expect.any(String));

    await request(fixture.app)
      .post("/api/hospital/pools/L3_VENT/verify")
      .set(fixture.asHospital("h1"));

    const after = await request(fixture.app)
      .get("/api/admin/alerts")
      .set(fixture.asAdmin());
    const h1L3 = after.body.alerts.filter(
      (alert) => alert.type === "STALE_COUNT" && alert.hospitalId === "h1" && alert.bedClass === "L3_VENT",
    );
    expect(h1L3).toHaveLength(0);
  });

  it("raises GPS_ANOMALY for a jump", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    fixture.advance(15_000);
    await request(fixture.app)
      .post(`/api/requests/${created.body.request.id}/ping`)
      .set(fixture.asAmbulance("WB-01"))
      .send({ lat: 0, lng: 10, ts: fixture.now() });

    const response = await request(fixture.app)
      .get("/api/admin/alerts")
      .set(fixture.asAdmin());
    expect(response.body.alerts.some((alert) => alert.type === "GPS_ANOMALY")).toBe(true);
  });

  it("raises LOCK_EXPIRING and SILENT_AMBULANCE near the deadline", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    await request(fixture.app)
      .post(`/api/hospital/offers/${created.body.request.id}/accept`)
      .set(fixture.asHospital("h1"));

    fixture.advance(15 * 60_000);
    const response = await request(fixture.app)
      .get("/api/admin/alerts")
      .set(fixture.asAdmin());
    const types = response.body.alerts.map((alert) => alert.type);
    expect(types).toContain("LOCK_EXPIRING");
    expect(types).toContain("SILENT_AMBULANCE");
  });

  it("raises ER_FULL and REJECTED_ALL", async () => {
    const fixture = createFixture({ hospitals: makeHospitals().slice(0, 3) });
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await request(fixture.app)
      .post(`/api/hospital/offers/${id}/accept`)
      .set(fixture.asHospital("h1"));
    await request(fixture.app)
      .post(`/api/hospital/requests/${id}/er-full`)
      .set(fixture.asHospital("h1"))
      .send({ sisterHospitalId: "h2" });

    const afterHandoff = await request(fixture.app)
      .get("/api/admin/alerts")
      .set(fixture.asAdmin());
    expect(afterHandoff.body.alerts.some((alert) => alert.type === "ER_FULL")).toBe(true);

    // The ER-full hospital is excluded, so the next rejection escalates h3.
    await request(fixture.app)
      .post(`/api/hospital/offers/${id}/reject`)
      .set(fixture.asHospital("h2"));
    await request(fixture.app)
      .post(`/api/hospital/offers/${id}/reject`)
      .set(fixture.asHospital("h3"));

    const afterReject = await request(fixture.app)
      .get("/api/admin/alerts")
      .set(fixture.asAdmin());
    expect(afterReject.body.alerts.some((alert) => alert.type === "REJECTED_ALL")).toBe(true);
  });
});

describe("audit endpoints", () => {
  it("lists the chain, verifies it and anchors the head", async () => {
    const fixture = createFixture();
    await request(fixture.app)
      .post("/api/hospital/pools/L3_VENT/verify")
      .set(fixture.asHospital("h1"));

    const listed = await request(fixture.app)
      .get("/api/admin/audit")
      .set(fixture.asAdmin());
    expect(listed.status).toBe(200);
    expect(listed.body.events.length).toBeGreaterThan(0);
    expect(listed.body.events[0]).toMatchObject({
      seq: 1,
      type: "POOL",
      reasonCode: "NODAL_VERIFY",
    });
    expect(listed.body.events[0].timestamp).toMatch(/Z$/);
    expect(JSON.stringify(listed.body)).not.toContain("vitals");

    const verified = await request(fixture.app)
      .post("/api/admin/audit/verify")
      .set(fixture.asAdmin());
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({ ok: true });

    const anchored = await request(fixture.app)
      .post("/api/admin/audit/anchor")
      .set(fixture.asAdmin());
    expect(anchored.status).toBe(200);
    expect(anchored.body.anchor).toMatchObject({
      seq: listed.body.events.length,
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });

    const verifiedAgain = await request(fixture.app)
      .post("/api/admin/audit/verify")
      .set(fixture.asAdmin());
    expect(verifiedAgain.body.ok).toBe(true);
  });

  it("keeps hospitals out of the audit endpoints", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .get("/api/admin/audit")
      .set(fixture.asHospital("h1"));
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "FORBIDDEN_ROLE" });
  });
});
