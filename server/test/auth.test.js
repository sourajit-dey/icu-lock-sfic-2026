import { describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";

import { config } from "../src/config.js";
import { NOW } from "./helpers/domain.js";
import { createFixture } from "./helpers/api.js";

describe("hospital login", () => {
  it("exchanges the PIN for a hospital JWT", async () => {
    const fixture = createFixture();
    const response = await fixture.loginHospital("h1");

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ role: "HOSPITAL", hospitalId: "h1" });
    expect(response.body.token).toEqual(expect.any(String));
    expect(response.body.expiresInSec).toBe(config.JWT_TTL_MIN * 60);
    expect(JSON.stringify(response.body)).not.toContain(fixture.pin);

    const state = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${response.body.token}`);
    expect(state.status).toBe(200);
    expect(state.body.role).toBe("HOSPITAL");
    expect(state.body.hospital.id).toBe("h1");
  });

  it("answers the same 401 for a wrong PIN and an unknown hospital", async () => {
    const fixture = createFixture();
    const wrong = await fixture.loginHospital("h1", "000000");
    const unknown = await fixture.loginHospital("nope", fixture.pin);

    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: "UNAUTHORIZED" });
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual({ error: "UNAUTHORIZED" });
  });

  it("rate limits by hospital and IP, then recovers", async () => {
    const fixture = createFixture();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fixture.loginHospital("h1", "000000");
      expect(response.status).toBe(401);
    }

    const limited = await fixture.loginHospital("h1", "000000");
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("RATE_LIMITED");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);

    fixture.advance(5 * 60_000 + 1);
    const afterWindow = await fixture.loginHospital("h1", "000000");
    expect(afterWindow.status).toBe(401);
  });

  it("audits both outcomes without the PIN", async () => {
    const fixture = createFixture();
    await fixture.loginHospital("h1", "000000");
    await fixture.loginHospital("h1");

    const audit = fixture.store.audit.all();
    const auth = audit.filter((event) => event.type === "AUTH");
    expect(auth.map((event) => event.reasonCode)).toEqual(["LOGIN_FAILED", "LOGIN"]);
    expect(JSON.stringify(audit)).not.toContain(fixture.pin);
  });

  it("never writes an unknown hospital id into the audit chain", async () => {
    const fixture = createFixture();
    const response = await fixture.loginHospital("Asha patient BP 90/60", "000000");
    expect(response.status).toBe(401);
    expect(JSON.stringify(fixture.store.audit.all())).not.toContain("Asha");
  });
});

describe("admin login", () => {
  it("issues an admin JWT", async () => {
    const fixture = createFixture();
    const response = await fixture.loginAdmin();
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ role: "ADMIN" });

    const overview = await request(fixture.app)
      .get("/api/admin/overview")
      .set("Authorization", `Bearer ${response.body.token}`);
    expect(overview.status).toBe(200);
    expect(overview.body.role).toBe("ADMIN");
  });

  it("rate limits a wrong PIN by IP", async () => {
    const fixture = createFixture();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await fixture.loginAdmin("000000")).status).toBe(401);
    }
    expect((await fixture.loginAdmin("000000")).status).toBe(429);
  });
});

describe("authorization", () => {
  it("keeps a hospital token out of admin routes", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .get("/api/admin/overview")
      .set(fixture.asHospital("h1"));
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "FORBIDDEN_ROLE" });
  });

  it("keeps the admin token out of hospital actions", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .post("/api/hospital/pools/L3_VENT/verify")
      .set(fixture.asAdmin());
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "FORBIDDEN_ROLE" });
  });

  it("keeps an ambulance token out of admin routes", async () => {
    const fixture = createFixture();
    const response = await request(fixture.app)
      .get("/api/admin/overview")
      .set(fixture.asAmbulance("WB-01"));
    expect(response.status).toBe(401);
  });

  it("rejects a request without any token", async () => {
    const fixture = createFixture();
    expect((await request(fixture.app).get("/api/state")).status).toBe(401);
    expect((await request(fixture.app).get("/api/hospital/offers")).status).toBe(401);
  });
});

describe("tokens", () => {
  it("accepts an issued ambulance token and refuses a tampered one", async () => {
    const fixture = createFixture();
    const good = fixture.tokens.issueAmbulanceToken("WB-01");
    const tampered = `${good.slice(0, -1)}${good.endsWith("A") ? "B" : "A"}`;

    expect(
      (await request(fixture.app).get("/api/state").set("Authorization", `Bearer ${good}`))
        .status,
    ).toBe(200);
    expect(
      (
        await request(fixture.app)
          .get("/api/state")
          .set("Authorization", `Bearer ${tampered}`)
      ).status,
    ).toBe(401);
  });

  it("refuses an ambulance token for a registration that was never issued", async () => {
    const fixture = createFixture();
    const token = fixture.tokens.issueAmbulanceToken("WB-99");
    const response = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(401);
  });

  it("answers AUTH_EXPIRED for an expired hospital JWT", async () => {
    const fixture = createFixture();
    const expired = jwt.sign(
      {
        role: "HOSPITAL",
        hospitalId: "h1",
        exp: Math.floor((NOW - 60_000) / 1000),
      },
      config.JWT_SECRET,
      { algorithm: "HS256" },
    );
    const response = await request(fixture.app)
      .get("/api/state")
      .set("Authorization", `Bearer ${expired}`);
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "AUTH_EXPIRED" });
  });

  it("refuses a JWT signed with the HMAC secret", async () => {
    const fixture = createFixture();
    const forged = jwt.sign({ role: "ADMIN" }, config.HMAC_SECRET, {
      algorithm: "HS256",
      expiresIn: "5m",
    });
    const response = await request(fixture.app)
      .get("/api/admin/overview")
      .set("Authorization", `Bearer ${forged}`);
    expect(response.status).toBe(401);
  });
});

describe("dev/simulator PIN autofill endpoint", () => {
  it("exposes current hospital and admin PINs outside production and logs in with them", async () => {
    const fixture = createFixture();
    const res = await request(fixture.app).get("/api/pins");
    expect(res.status).toBe(200);
    expect(res.body.hospitalPins.h1).toBe(fixture.pin);
    expect(res.body.adminPin).toBe(fixture.adminPin);

    const hospLogin = await fixture.loginHospital("h1", res.body.hospitalPins.h1);
    expect(hospLogin.status).toBe(200);
    const adminLogin = await fixture.loginAdmin(res.body.adminPin);
    expect(adminLogin.status).toBe(200);
  });

  it("hides /api/pins with 404 in production when SIMULATOR is false", async () => {
    const { createApp } = await import("../src/app.js");
    const prodApp = createApp({
      config: { ...config, IS_PRODUCTION: true, NODE_ENV: "production", SIMULATOR: false },
    });
    const res = await request(prodApp).get("/api/pins");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "NOT_FOUND" });
  });
});
