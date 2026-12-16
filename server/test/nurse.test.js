import { describe, expect, it } from "vitest";
import request from "supertest";

import { createFixture } from "./helpers/api.js";

describe("POST /api/nurse/action", () => {
  it("applies one +1 Free and spends the token", async () => {
    const fixture = createFixture();
    await request(fixture.app)
      .post("/api/hospital/pools/L3_VENT/adjust")
      .set(fixture.asHospital("h1"))
      .send({ delta: -1 });
    expect(fixture.store.pool("h1", "L3_VENT").occupied).toBe(1);

    const { token } = fixture.tokens.issueNurseAction({
      hospitalId: "h1",
      bedClass: "L3_VENT",
      promptId: "prompt-1",
    });

    const response = await request(fixture.app)
      .post("/api/nurse/action")
      .send({ token });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ hospitalId: "h1" });
    expect(response.body.pool).toMatchObject({
      occupied: 0,
      vacant: 2,
      verifiedBy: "NURSE",
      freshness: "FRESH",
    });

    const replay = await request(fixture.app)
      .post("/api/nurse/action")
      .send({ token });

    expect(replay.status).toBe(409);
    expect(replay.body).toEqual({ error: "ACTION_ALREADY_CONSUMED" });
    expect(fixture.store.pool("h1", "L3_VENT").occupied).toBe(0);
    expect(
      fixture.store.audit.all().filter((event) => event.reasonCode === "NURSE_FREE"),
    ).toHaveLength(1);
  });

  it("never frees below zero", async () => {
    const fixture = createFixture();
    const { token } = fixture.tokens.issueNurseAction({
      hospitalId: "h2",
      bedClass: "L2_ICU",
      promptId: "prompt-2",
    });

    const response = await request(fixture.app)
      .post("/api/nurse/action")
      .send({ token });
    expect(response.status).toBe(200);
    expect(response.body.pool.occupied).toBe(0);
  });

  it("rejects a forged action token", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .post("/api/nurse/action")
      .send({ token: "not-a-token" });
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "ACTION_INVALID" });
  });

  it("rate limits per IP", async () => {
    const fixture = createFixture();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(
        (await request(fixture.app).post("/api/nurse/action").send({ token: "bad" }))
          .status,
      ).toBe(401);
    }
    const limited = await request(fixture.app)
      .post("/api/nurse/action")
      .send({ token: "bad" });
    expect(limited.status).toBe(429);
  });
});
