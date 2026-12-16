import { describe, expect, it } from "vitest";
import request from "supertest";

import { createApp } from "../src/app.js";
import { config } from "../src/config.js";

const app = createApp();

describe("GET /api/health", () => {
  it("answers 200 with a small JSON body", async () => {
    const response = await request(app).get("/api/health");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, service: "icu-lock" });
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("never echoes a secret", async () => {
    const response = await request(app).get("/api/health");
    const body = JSON.stringify(response.body);
    expect(body).not.toContain(config.JWT_SECRET);
    expect(body).not.toContain(config.HMAC_SECRET);
    expect(body.toLowerCase()).not.toContain("secret");
  });
});

describe("the routes that must not exist", () => {
  it.each(["/api/demo", "/api/dev", "/api/demo/anything", "/api/dev/seed"])(
    "answers 404 NOT_FOUND for %s",
    async (path) => {
      const response = await request(app).get(path);
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "NOT_FOUND" });
    },
  );

  it("hides the simulator routes when SIMULATOR is off", async () => {
    expect(config.SIMULATOR).toBe(false);
    const response = await request(app).get("/api/sim/status");
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "NOT_FOUND" });
  });

  it("returns JSON for any unknown API path", async () => {
    const response = await request(app).post("/api/nothing/here").send({});
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "NOT_FOUND" });
  });
});

describe("hardening", () => {
  it("sets helmet security headers", async () => {
    const response = await request(app).get("/api/health");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
  });

  it("does not advertise Express", async () => {
    const response = await request(app).get("/api/health");
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  it("rejects an oversized JSON body", async () => {
    const response = await request(app)
      .post("/api/anything")
      .set("content-type", "application/json")
      .send({ blob: "x".repeat(1024 * 1024 + 10) });
    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: "PAYLOAD_TOO_LARGE" });
  });
});
