import { describe, expect, it } from "vitest";
import request from "supertest";

import { createFixture } from "./helpers/api.js";

const poolUrl = (bedClass, action) => `/api/hospital/pools/${bedClass}/${action}`;

describe("bed count workflow", () => {
  it("verifies a stale count and resets freshness", async () => {
    const fixture = createFixture();
    fixture.advance(400 * 60_000);

    const stale = await request(fixture.app)
      .get("/api/hospital/offers")
      .set(fixture.asHospital("h1"));
    expect(stale.status).toBe(200);
    expect(stale.body.hospital.pools.L3_VENT.freshness).toBe("STALE");

    const response = await request(fixture.app)
      .post(poolUrl("L3_VENT", "verify"))
      .set(fixture.asHospital("h1"));

    expect(response.status).toBe(200);
    expect(response.body.pool).toMatchObject({
      bedClass: "L3_VENT",
      freshness: "FRESH",
      verifiedBy: "NODAL",
      vacant: 2,
    });
    expect(response.body.pool.ageMin).toBe(0);
  });

  it("takes a bed with -1 and frees one with +1", async () => {
    const fixture = createFixture();

    const taken = await request(fixture.app)
      .post(poolUrl("L3_VENT", "adjust"))
      .set(fixture.asHospital("h1"))
      .send({ delta: -1 });
    expect(taken.status).toBe(200);
    expect(taken.body.pool).toMatchObject({ occupied: 1, vacant: 1 });

    const freed = await request(fixture.app)
      .post(poolUrl("L3_VENT", "adjust"))
      .set(fixture.asHospital("h1"))
      .send({ delta: 1 });
    expect(freed.status).toBe(200);
    expect(freed.body.pool).toMatchObject({ occupied: 0, vacant: 2 });
  });

  it("refuses to take a bed from a full pool", async () => {
    const fixture = createFixture();
    const full = await request(fixture.app)
      .post(poolUrl("L3_VENT", "set"))
      .set(fixture.asHospital("h1"))
      .send({ capacity: 1, occupied: 1 });
    expect(full.status).toBe(200);

    const response = await request(fixture.app)
      .post(poolUrl("L3_VENT", "adjust"))
      .set(fixture.asHospital("h1"))
      .send({ delta: -1 });
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "NO_VACANCY" });
  });

  it("sets capacity and occupied exactly", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .post(poolUrl("L2_ICU", "set"))
      .set(fixture.asHospital("h1"))
      .send({ capacity: 6, occupied: 2 });

    expect(response.status).toBe(200);
    expect(response.body.pool).toMatchObject({
      capacity: 6,
      occupied: 2,
      locked: 0,
      vacant: 4,
      freshness: "FRESH",
    });
  });

  it("refuses a count below the locked beds", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    const lock = await request(fixture.app)
      .post(`/api/hospital/offers/${id}/accept`)
      .set(fixture.asHospital("h1"));
    expect(lock.status).toBe(200);
    expect(lock.body.locked).toBe(true);

    const response = await request(fixture.app)
      .post(poolUrl("L3_VENT", "set"))
      .set(fixture.asHospital("h1"))
      .send({ capacity: 0, occupied: 0 });
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "COUNT_BELOW_LOCKED" });
  });

  it("only changes the hospital in the token", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .post(poolUrl("L3_VENT", "set"))
      .set(fixture.asHospital("h1"))
      .send({ capacity: 9, occupied: 0 });

    expect(response.status).toBe(200);
    expect(fixture.store.pool("h1", "L3_VENT").capacity).toBe(9);
    expect(fixture.store.pool("h2", "L3_VENT").capacity).toBe(3);
  });

  it("writes the fixed reason codes to the audit chain", async () => {
    const fixture = createFixture();
    await request(fixture.app)
      .post(poolUrl("L3_VENT", "verify"))
      .set(fixture.asHospital("h1"));
    await request(fixture.app)
      .post(poolUrl("L3_VENT", "adjust"))
      .set(fixture.asHospital("h1"))
      .send({ delta: -1 });
    await request(fixture.app)
      .post(poolUrl("L3_VENT", "set"))
      .set(fixture.asHospital("h1"))
      .send({ capacity: 4, occupied: 1 });

    const poolEvents = fixture.store.audit
      .all()
      .filter((event) => event.type === "POOL");
    expect(poolEvents.map((event) => event.reasonCode)).toEqual([
      "NODAL_VERIFY",
      "NODAL_ADJUST",
      "NODAL_SET",
    ]);
  });

  it("validates the body and the bed class", async () => {
    const fixture = createFixture();
    const auth = fixture.asHospital("h1");

    const badDelta = await request(fixture.app)
      .post(poolUrl("L3_VENT", "adjust"))
      .set(auth)
      .send({ delta: 2 });
    expect(badDelta.status).toBe(400);
    expect(badDelta.body.error).toBe("VALIDATION_FAILED");

    const missing = await request(fixture.app)
      .post(poolUrl("L3_VENT", "set"))
      .set(auth)
      .send({ capacity: 3 });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("VALIDATION_FAILED");

    const extra = await request(fixture.app)
      .post(poolUrl("L3_VENT", "set"))
      .set(auth)
      .send({ capacity: 3, occupied: 0, notes: "patient stable" });
    expect(extra.status).toBe(400);

    const badClass = await request(fixture.app)
      .post(poolUrl("WARD", "verify"))
      .set(auth);
    expect(badClass.status).toBe(400);
    expect(badClass.body).toEqual({ error: "INVALID_BED_CLASS" });
  });
});
