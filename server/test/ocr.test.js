import { describe, expect, it } from "vitest";

import { config } from "../src/config.js";
import {
  CACHED_OCR_RESULT,
  createOcr,
  normaliseOcrResult,
  normaliseVitals,
} from "../src/services/ocr.js";

/**
 * OCR contract tests (AGENT.md §15). No test touches the network: the provider
 * is a fake fetch, and the timeout test uses a deliberately tiny limit.
 */

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

function geminiConfig(overrides = {}) {
  return {
    ...config,
    OCR_MODE: "gemini",
    GEMINI_API_KEY: "test-gemini-key",
    GEMINI_MODEL: "gemini-test",
    OCR_TIMEOUT_MS: 25,
    ...overrides,
  };
}

function geminiResponse(payload) {
  return {
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
    }),
  };
}

describe("cached OCR", () => {
  it("returns the canned slip with no key and no network", async () => {
    const ocr = createOcr({ config: { ...config, OCR_MODE: "cached" } });
    const outcome = await ocr.extract({ buffer: JPEG, mimeType: "image/jpeg" });

    expect(outcome.ok).toBe(true);
    expect(outcome.result).toBe(CACHED_OCR_RESULT);
    expect(outcome.result.source).toBe("cached");
    expect(outcome.result.vitals.spo2).toBe(91);
  });

  it("still rejects an empty image", async () => {
    const ocr = createOcr({ config });
    const outcome = await ocr.extract({ buffer: Buffer.alloc(0), mimeType: "image/jpeg" });
    expect(outcome).toMatchObject({ ok: false, reason: "INVALID_INPUT" });
  });
});

describe("Gemini OCR", () => {
  it("sends the image once and keeps only allowlisted fields", async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      return geminiResponse({
        bedClass: "L2_ICU",
        vitals: {
          ageYears: "60",
          sex: "F",
          spo2: "88",
          bp: "90/60",
          pulse: 106,
          gcs: 14,
          temperatureC: 38.2,
          chiefComplaint: "  Shortness   of breath ",
          patientName: "Asha",
          phone: "9999999999",
          diagnosis: "sepsis",
        },
      });
    };

    const ocr = createOcr({
      config: geminiConfig(),
      fetchImpl,
      timeoutMs: 200,
    });
    const outcome = await ocr.extract({ buffer: JPEG, mimeType: "image/jpeg" });

    expect(outcome.ok).toBe(true);
    expect(outcome.result).toEqual({
      source: "gemini",
      bedClass: "L2_ICU",
      vitals: {
        ageYears: 60,
        sex: "F",
        spo2: 88,
        bp: "90/60",
        pulse: 106,
        gcs: 14,
        temperatureC: 38.2,
        chiefComplaint: "Shortness of breath",
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("models/gemini-test:generateContent");
    expect(calls[0].url).not.toContain("test-gemini-key");
    expect(calls[0].options.headers["x-goog-api-key"]).toBe("test-gemini-key");
    const body = JSON.parse(calls[0].options.body);
    const imagePart = body.contents[0].parts.find((part) => part.inline_data);
    expect(imagePart.inline_data.mime_type).toBe("image/jpeg");
    expect(imagePart.inline_data.data).toBe(JPEG.toString("base64"));
    expect(calls[0].options.body).not.toContain("Asha");
  });

  it("falls back when the provider returns non-JSON text", async () => {
    const fetchImpl = async () => ({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "not json at all" }] } }],
      }),
    });
    const ocr = createOcr({ config: geminiConfig(), fetchImpl, timeoutMs: 200 });
    const outcome = await ocr.extract({ buffer: JPEG, mimeType: "image/jpeg" });
    expect(outcome).toMatchObject({ ok: false, reason: "PARSE", result: null });
  });

  it("falls back on an HTTP error", async () => {
    const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
    const ocr = createOcr({ config: geminiConfig(), fetchImpl, timeoutMs: 200 });
    const outcome = await ocr.extract({ buffer: JPEG, mimeType: "image/jpeg" });
    expect(outcome).toMatchObject({ ok: false, reason: "HTTP_ERROR", result: null });
  });

  it("falls back after the 4 second budget (shortened here)", async () => {
    const fetchImpl = () => new Promise(() => {});
    const ocr = createOcr({ config: geminiConfig(), fetchImpl, timeoutMs: 10 });
    const outcome = await ocr.extract({ buffer: JPEG, mimeType: "image/jpeg" });
    expect(outcome).toMatchObject({ ok: false, reason: "TIMEOUT", result: null });
  });

  it("falls back without a key instead of calling the provider", async () => {
    let called = false;
    const ocr = createOcr({
      config: geminiConfig({ GEMINI_API_KEY: null }),
      fetchImpl: async () => {
        called = true;
      },
      timeoutMs: 200,
    });
    const outcome = await ocr.extract({ buffer: JPEG, mimeType: "image/jpeg" });
    expect(outcome).toMatchObject({ ok: false, reason: "NO_KEY", result: null });
    expect(called).toBe(false);
  });
});

describe("OCR field normalisation", () => {
  it("drops unknown keys and out-of-range values", () => {
    expect(
      normaliseVitals({
        ageYears: 200,
        sex: "X",
        spo2: 101,
        bp: "90/60",
        pulse: 3.5,
        gcs: 16,
        temperatureC: 12,
        chiefComplaint: "ok",
        patientName: "hidden",
      }),
    ).toEqual({ bp: "90/60", chiefComplaint: "ok" });
  });

  it("normalises BP and rejects prose in that field", () => {
    expect(normaliseVitals({ bp: " 100 / 70 " })).toEqual({ bp: "100/70" });
    expect(normaliseVitals({ bp: "BP 100/70" })).toBeNull();
  });

  it("accepts a flat result and a bed class alias in the exact enum", () => {
    expect(
      normaliseOcrResult({ bed_class: "L3_VENT", spo2: 90 }, "gemini"),
    ).toEqual({
      source: "gemini",
      bedClass: "L3_VENT",
      vitals: { spo2: 90 },
    });
  });

  it("returns null when there is nothing usable", () => {
    expect(normaliseOcrResult({ patientName: "Asha" }, "gemini")).toBeNull();
    expect(normaliseOcrResult(null, "gemini")).toBeNull();
  });
});
