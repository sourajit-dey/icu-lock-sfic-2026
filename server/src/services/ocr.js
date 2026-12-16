import { BED_CLASSES } from "../domain/pools.js";

/**
 * Slip OCR (AGENT.md §15).
 *
 * Gemini Vision reads a paper slip and returns a small, closed set of fields.
 * Everything outside that allowlist (patient name, phone number, diagnosis,
 * free notes) is discarded before the result reaches the request. The photo is
 * never logged and never written to disk.
 *
 * On no key, provider error, bad JSON or a 4 second timeout the caller gets
 * `{ ok:false }` and the UI shows the three bed-type buttons. That is a normal
 * outcome, not an exception.
 */

const BED_CLASS_SET = new Set(BED_CLASSES);

export const CACHED_OCR_RESULT = Object.freeze({
  source: "cached",
  bedClass: "L3_VENT",
  vitals: Object.freeze({
    ageYears: 54,
    sex: "M",
    spo2: 91,
    bp: "100/70",
    pulse: 112,
    gcs: 13,
    temperatureC: 37.4,
    chiefComplaint: "Breathlessness",
  }),
});

const PROMPT = [
  "Read this paper hospital admission slip.",
  "Return only strict JSON, with no markdown and no commentary.",
  'Shape: {"bedClass":"L3_VENT"|"L2_ICU"|"SISTER_QUOTA"|null,',
  '"vitals":{"ageYears":number|null,"sex":"M"|"F"|"O"|null,',
  '"spo2":number|null,"bp":"systolic/diastolic"|null,"pulse":number|null,',
  '"gcs":number|null,"temperatureC":number|null,',
  '"chiefComplaint":"short phrase"|null}}.',
  "Do not include the patient name, phone number, address, hospital name, or diagnosis.",
  "If a value is unreadable, use null instead of guessing.",
].join(" ");

function toNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function inRange(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned === "") return null;
  return cleaned.slice(0, maxLength);
}

/** Normalises "100 / 70" to "100/70" and rejects prose in the BP field. */
function cleanBp(value) {
  if (typeof value !== "string") return null;
  const compact = value.replace(/\s+/g, "");
  return /^\d{2,3}\/\d{2,3}$/.test(compact) ? compact : null;
}

/**
 * Keeps only the fields a hospital card can show, with the same bounds as the
 * create-request schema. Unknown keys are dropped silently.
 */
export function normaliseVitals(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;

  const vitals = {};

  const ageYears = toNumber(input.ageYears);
  if (ageYears !== null && Number.isInteger(ageYears) && inRange(ageYears, 0, 130)) {
    vitals.ageYears = ageYears;
  }

  if (input.sex === "M" || input.sex === "F" || input.sex === "O") {
    vitals.sex = input.sex;
  }

  const spo2 = toNumber(input.spo2);
  if (spo2 !== null && inRange(spo2, 0, 100)) vitals.spo2 = spo2;

  const bp = cleanBp(input.bp);
  if (bp !== null) vitals.bp = bp;

  const pulse = toNumber(input.pulse);
  if (pulse !== null && Number.isInteger(pulse) && inRange(pulse, 0, 300)) {
    vitals.pulse = pulse;
  }

  const gcs = toNumber(input.gcs);
  if (gcs !== null && Number.isInteger(gcs) && inRange(gcs, 3, 15)) {
    vitals.gcs = gcs;
  }

  const temperatureC = toNumber(input.temperatureC);
  if (temperatureC !== null && inRange(temperatureC, 20, 45)) {
    vitals.temperatureC = temperatureC;
  }

  const chiefComplaint = cleanText(input.chiefComplaint, 200);
  if (chiefComplaint !== null) vitals.chiefComplaint = chiefComplaint;

  return Object.keys(vitals).length > 0 ? vitals : null;
}

function normaliseBedClass(value) {
  if (typeof value !== "string") return null;
  const candidate = value.trim().toUpperCase();
  return BED_CLASS_SET.has(candidate) ? candidate : null;
}

function parseJsonLoose(text) {
  if (typeof text !== "string") return null;
  const withoutFence = text
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
  const start = withoutFence.indexOf("{");
  const end = withoutFence.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(withoutFence.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

/** Accepts both `{vitals:{...}}` and a flat `{spo2:...}` result. */
export function normaliseOcrResult(parsed, source = "gemini") {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const vitalsSource =
    parsed.vitals && typeof parsed.vitals === "object" && !Array.isArray(parsed.vitals)
      ? parsed.vitals
      : parsed;
  const vitals = normaliseVitals(vitalsSource);
  const bedClass = normaliseBedClass(
    parsed.bedClass ?? parsed.bed_class ?? parsed.suggestedBedClass,
  );

  if (!vitals && !bedClass) return null;
  return { source, bedClass, vitals };
}

function geminiText(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return null;
  const text = parts
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("\n")
    .trim();
  return text === "" ? null : text;
}

/**
 * `fetchImpl` is injectable so tests never touch the network. The timeout is a
 * race, not only an AbortController, so a provider client that ignores the
 * signal still resolves into the button fallback.
 */
export function createOcr({
  config,
  fetchImpl = globalThis.fetch,
  timeoutMs = config?.OCR_TIMEOUT_MS ?? 4000,
} = {}) {
  if (!config) throw new Error("createOcr needs config");

  const mode = config.OCR_MODE;
  const apiKey = config.GEMINI_API_KEY || null;
  const model = config.GEMINI_MODEL || "gemini-2.5-flash";

  async function extract({ buffer, mimeType } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return { ok: false, reason: "INVALID_INPUT", result: null };
    }

    if (mode === "cached") {
      return { ok: true, reason: null, result: CACHED_OCR_RESULT };
    }

    if (!apiKey) {
      return { ok: false, reason: "NO_KEY", result: null };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, reason: "ERROR", result: null };
    }

    const controller = new AbortController();
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ timedOut: true });
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      const url =
        "https://generativelanguage.googleapis.com/v1beta/models/" +
        `${encodeURIComponent(model)}:generateContent`;
      const request = fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // A header keeps the key out of proxy and access logs.
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: PROMPT },
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: buffer.toString("base64"),
                  },
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
          },
        }),
        signal: controller.signal,
      });

      const raced = await Promise.race([request, timeout]);
      if (raced?.timedOut) {
        return { ok: false, reason: "TIMEOUT", result: null };
      }
      if (!raced?.ok) {
        return { ok: false, reason: "HTTP_ERROR", result: null };
      }

      const payload = await raced.json();
      const text = geminiText(payload);
      const result = normaliseOcrResult(parseJsonLoose(text), "gemini");
      if (!result) {
        return { ok: false, reason: "PARSE", result: null };
      }
      return { ok: true, reason: null, result };
    } catch (error) {
      if (error?.name === "AbortError") {
        return { ok: false, reason: "TIMEOUT", result: null };
      }
      return { ok: false, reason: "ERROR", result: null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return { extract, mode, model };
}
