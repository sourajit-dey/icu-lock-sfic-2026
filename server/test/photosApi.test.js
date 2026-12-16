import request from "supertest";
import { describe, expect, it } from "vitest";

import { config } from "../src/config.js";
import { createOcr } from "../src/services/ocr.js";
import { MINUTE } from "./helpers/domain.js";
import { createFixture } from "./helpers/api.js";

/**
 * Photo and OCR API tests (AGENT.md §15, §19 P5):
 *   - the photo is memory-only and reachable only by an offered hospital,
 *   - it is deleted when the request ends or after an hour,
 *   - every OCR failure is a normal fallback to the three bed-type buttons.
 */

const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

const upload = (fixture, id, options = {}) => {
  const {
    buffer = JPEG,
    contentType = "image/jpeg",
    filename = "slip.jpg",
    vehicleReg = "WB-01",
    field = "photo",
  } = options;
  return request(fixture.app)
    .post(`/api/requests/${id}/photo`)
    .set(fixture.asAmbulance(vehicleReg))
    .attach(field, buffer, { filename, contentType });
};

const photoUrl = (id) => `/api/hospital/offers/${id}/photo`;

describe("slip photo upload", () => {
  it("stores bytes in memory, runs cached OCR and attaches unverified vitals", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const response = await upload(fixture, id);
    expect(response.status).toBe(200);
    expect(response.body.photo).toMatchObject({
      mimeType: "image/jpeg",
      sizeBytes: JPEG.length,
    });
    expect(response.body.photo.ref).toEqual(expect.any(String));
    expect(response.body.ocr).toMatchObject({
      source: "cached",
      bedClass: "L3_VENT",
    });
    expect(response.body.ocr.vitals).toMatchObject({ spo2: 91, pulse: 112 });
    expect(response.body.fallback).toBe(false);
    expect(response.body.reason).toBeNull();

    expect(response.body.request.photoRef).toBe(response.body.photo.ref);
    expect(response.body.request.unverifiedVitals.spo2).toBe(91);
    expect(fixture.store.request(id).photoRef).toBe(response.body.photo.ref);
    expect(fixture.photos.size).toBe(1);
  });

  it("keeps the bytes out of admin and unauthorised hospital payloads", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    const uploaded = await upload(fixture, id);

    const admin = await request(fixture.app)
      .get("/api/admin/overview")
      .set(fixture.asAdmin());
    const adminRow = admin.body.ambulances.find((row) => row.id === id);
    expect(adminRow.unverifiedVitals).toBeNull();
    expect(adminRow.photoRef).toBeNull();

    const offered = await request(fixture.app)
      .get("/api/hospital/offers")
      .set(fixture.asHospital("h2"));
    const offerRow = offered.body.offers.find((row) => row.id === id);
    expect(offerRow.photoRef).toBe(uploaded.body.photo.ref);
    expect(offerRow.unverifiedVitals.spo2).toBe(91);

    const notOffered = await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h4"));
    expect(notOffered.status).toBe(403);
    expect(notOffered.body).toEqual({ error: "FORBIDDEN_HOSPITAL" });

    const adminPhoto = await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asAdmin());
    expect(adminPhoto.status).toBe(403);
    expect(adminPhoto.body).toEqual({ error: "FORBIDDEN_ROLE" });
  });

  it("serves the image to an offered hospital with no-store headers", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await upload(fixture, id);

    const response = await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h2"))
      .buffer(true)
      .parse((res, callback) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
      });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("image/jpeg");
    expect(response.headers["content-disposition"]).toBe(
      'inline; filename="slip.jpg"',
    );
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(Buffer.compare(response.body, JPEG)).toBe(0);
  });

  it("accepts a PNG and ignores the client's filename", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const uploaded = await upload(fixture, id, {
      buffer: PNG,
      contentType: "image/png",
      filename: "patient-name.png",
    });
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.photo.mimeType).toBe("image/png");

    const response = await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h2"));
    expect(response.headers["content-disposition"]).toBe(
      'inline; filename="slip.png"',
    );
  });

  it("refuses a photo for another vehicle", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const response = await upload(fixture, id, { vehicleReg: "WB-02" });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "FORBIDDEN_REQUEST" });
  });

  it("refuses a missing, oversized, non-image or spoofed file", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const missing = await request(fixture.app)
      .post(`/api/requests/${id}/photo`)
      .set(fixture.asAmbulance("WB-01"));
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: "PHOTO_REQUIRED" });

    const oversized = await upload(fixture, id, {
      buffer: Buffer.alloc(fixture.config.PHOTO_MAX_BYTES + 1, 0xff),
    });
    expect(oversized.status).toBe(413);
    expect(oversized.body).toEqual({ error: "PHOTO_TOO_LARGE" });

    const text = await upload(fixture, id, {
      buffer: Buffer.from("not an image"),
      contentType: "text/plain",
      filename: "slip.txt",
    });
    expect(text.status).toBe(400);
    expect(text.body).toEqual({ error: "INVALID_IMAGE" });

    const spoofed = await upload(fixture, id, {
      buffer: Buffer.from("still not an image"),
      contentType: "image/jpeg",
    });
    expect(spoofed.status).toBe(400);
    expect(spoofed.body).toEqual({ error: "INVALID_IMAGE" });
  });

  it("refuses an upload after the request has ended", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    await request(fixture.app)
      .post(`/api/requests/${id}/cancel`)
      .set(fixture.asAmbulance("WB-01"))
      .expect(200);

    const response = await upload(fixture, id);
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "FINAL" });
  });
});

describe("photo authorization over time", () => {
  it("revokes access when the offer is withdrawn", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await upload(fixture, id);

    await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h2"))
      .expect(200);

    await request(fixture.app)
      .post(`/api/hospital/offers/${id}/accept`)
      .set(fixture.asHospital("h1"))
      .expect(200);

    const withdrawn = await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h2"));
    expect(withdrawn.status).toBe(403);
    expect(withdrawn.body).toEqual({ error: "FORBIDDEN_HOSPITAL" });

    await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h1"))
      .expect(200);
  });

  it("hands the photo to the sister hospital after ER full", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    await upload(fixture, id);

    await request(fixture.app)
      .post(`/api/hospital/offers/${id}/accept`)
      .set(fixture.asHospital("h1"))
      .expect(200);

    await request(fixture.app)
      .post(`/api/hospital/requests/${id}/er-full`)
      .set(fixture.asHospital("h1"))
      .send({ sisterHospitalId: "h2" })
      .expect(200);

    await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h2"))
      .expect(200);

    const previous = await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h1"));
    expect(previous.status).toBe(403);
  });

  it("deletes the photo when the request ends", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    const uploaded = await upload(fixture, id);
    const ref = uploaded.body.photo.ref;

    expect(fixture.photos.get(ref)).not.toBeNull();
    await request(fixture.app)
      .post(`/api/requests/${id}/cancel`)
      .set(fixture.asAmbulance("WB-01"))
      .expect(200);

    expect(fixture.photos.get(ref)).toBeNull();
    expect(fixture.photos.size).toBe(0);

    const response = await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h2"));
    expect(response.status).toBe(403);
  });

  it("expires the photo after one hour", async () => {
    const fixture = createFixture();
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    const uploaded = await upload(fixture, id);

    fixture.advance(59 * MINUTE);
    await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h2"))
      .expect(200);

    fixture.advance(2 * MINUTE);
    const expired = await request(fixture.app)
      .get(photoUrl(id))
      .set(fixture.asHospital("h2"));
    expect(expired.status).toBe(410);
    expect(expired.body).toEqual({ error: "PHOTO_GONE" });
    expect(fixture.photos.get(uploaded.body.photo.ref)).toBeNull();
  });
});

describe("OCR fallback", () => {
  it("returns the button fallback, not an error, when the provider times out", async () => {
    const fixture = createFixture({
      ocr: {
        extract: async () => ({ ok: false, reason: "TIMEOUT", result: null }),
      },
    });
    const created = await fixture.createRequest("WB-01", {
      unverifiedVitals: { spo2: 84 },
    });
    const id = created.body.request.id;

    const response = await upload(fixture, id);
    expect(response.status).toBe(200);
    expect(response.body.ocr).toBeNull();
    expect(response.body.fallback).toBe(true);
    expect(response.body.reason).toBe("TIMEOUT");
    expect(response.body.request.unverifiedVitals.spo2).toBe(84);
    expect(response.body.request.photoRef).toBe(response.body.photo.ref);
  });

  it("uses a Gemini result when the provider returns one", async () => {
    const fetchImpl = async () => ({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    bedClass: "L2_ICU",
                    vitals: { spo2: 87, pulse: 108, patientName: "hidden" },
                  }),
                },
              ],
            },
          },
        ],
      }),
    });
    const fixture = createFixture({
      ocr: createOcr({
        config: {
          ...config,
          OCR_MODE: "gemini",
          GEMINI_API_KEY: "test-key",
          GEMINI_MODEL: "gemini-test",
          OCR_TIMEOUT_MS: 200,
        },
        fetchImpl,
        timeoutMs: 200,
      }),
    });
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const response = await upload(fixture, id);
    expect(response.status).toBe(200);
    expect(response.body.fallback).toBe(false);
    expect(response.body.ocr).toMatchObject({
      source: "gemini",
      bedClass: "L2_ICU",
      vitals: { spo2: 87, pulse: 108 },
    });
    expect(response.body.ocr.vitals).not.toHaveProperty("patientName");
    expect(response.body.request.unverifiedVitals).toEqual({
      spo2: 87,
      pulse: 108,
    });
  });

  it("does not leave a photo behind when the request ends during OCR", async () => {
    let finish;
    let entered;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const ocrStarted = new Promise((resolve) => {
      entered = resolve;
    });
    const fixture = createFixture({
      ocr: {
        extract: async () => {
          entered();
          await pending;
          return { ok: true, reason: null, result: null };
        },
      },
    });
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    // Start the upload and wait until the route is inside OCR, so the cancel
    // lands in the window this test is meant to cover.
    const inFlight = upload(fixture, id).then((response) => response);
    await ocrStarted;
    await request(fixture.app)
      .post(`/api/requests/${id}/cancel`)
      .set(fixture.asAmbulance("WB-01"))
      .expect(200);
    finish();

    const response = await inFlight;
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "FINAL" });
    expect(fixture.photos.size).toBe(0);
  });
});
