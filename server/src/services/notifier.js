import { DomainError } from "../domain/errors.js";

/**
 * Surgical guard for mock notifications (AGENT.md §13).
 *
 * Every outbound SMS or WhatsApp message is a fixed template that names a
 * hospital, a bed class and a countdown. It never needs a patient's vitals, a
 * diagnosis, or a name, so if one appears the message is not sent and the bug
 * is visible immediately.
 */

const SENSITIVE_PATTERNS = [
  { label: "vitals", pattern: /\b(?:vitals?|blood pressure|bp|spo2|sao2|saturation|pulse|heart rate|gcs)\b/i },
  { label: "vitals", pattern: /\b\d{2,3}\s*\/\s*\d{2,3}\b/ },
  { label: "vitals", pattern: /\b(?:temperature|temp)\b/i },
  { label: "vitals", pattern: /\b\d{2,3}(?:\.\d)?\s*(?:%|°|deg)\b/i },
  { label: "diagnosis", pattern: /\b(?:diagnosis|diagnosed|provisional diagnosis|differential)\b/i },
  { label: "diagnosis", pattern: /\b(?:stemi|stroke|sepsis|trauma|fracture|infarct|hemorrhage|haemorrhage)\b/i },
  { label: "patient", pattern: /\bpatient(?:'s)?\b/i },
  { label: "patient", pattern: /\b(?:mrno|mrn|uhid|ipno|aadhaar|aadhar)\s*[:=-]/i },
  { label: "patient", pattern: /\b(?:name|age|sex)\s*[:=-]/i },
];

/** Returns the first matching category, or null when the text is safe. */
export function findSensitiveContent(text) {
  if (typeof text !== "string") return null;
  for (const { label, pattern } of SENSITIVE_PATTERNS) {
    if (pattern.test(text)) return label;
  }
  return null;
}

export function assertSafeMessage(text) {
  if (typeof text !== "string" || text.trim() === "") {
    throw new DomainError("INVALID_INPUT", "A notification needs a message");
  }
  const sensitive = findSensitiveContent(text);
  if (sensitive) {
    throw new DomainError(
      "NOTIFIER_SENSITIVE_DATA",
      `A notification may not contain ${sensitive} details`,
    );
  }
  return text.trim();
}

/**
 * The mock notifier from AGENT.md §15. Messages land in an in-memory outbox that
 * the admin UI reads; nothing leaves the process. Sending is synchronous on
 * purpose so a template bug fails the request that triggered it.
 */
export function createNotifier({ clock = Date.now, onSend = null } = {}) {
  let outbox = [];
  let counter = 0;

  function sendMockSms({ to, text, kind = "SMS" }) {
    const safeText = assertSafeMessage(text);
    if (typeof to !== "string" || to.trim() === "") {
      throw new DomainError("INVALID_INPUT", "A notification needs a recipient");
    }
    counter += 1;
    const message = {
      id: `msg_${String(counter).padStart(4, "0")}`,
      kind,
      to: to.trim(),
      text: safeText,
      at: clock(),
    };
    outbox.push(message);
    if (onSend) onSend({ ...message });
    return { ...message };
  }

  return {
    sendMockSms,
    outbox: () => outbox.map((message) => ({ ...message })),
    clear: () => {
      outbox = [];
    },
  };
}

/** Convenience for route code: fixed templates, no free text. */
export const templates = Object.freeze({
  offerNew: (hospitalName, bedClass) =>
    `${hospitalName}: new ICU request for ${bedClass}. Open the console to accept.`,
  destinationChanged: (hospitalName) =>
    `Destination changed. Your bed is now held at ${hospitalName}.`,
  erFull: (sisterName) =>
    `The hospital is ER full. New destination: ${sisterName}.`,
  keepLockPrompt: (minutes) =>
    `Confirm you are still coming. The hospital will release the bed in ${minutes} minutes.`,
  silentPrompt:
    "ICU Lock: we lost your GPS signal. Keep the app open; the hospital may release the held bed.",
  divertPrompt:
    "ICU Lock: you appear to be moving away from your destination. Confirm you are still coming.",
  autoRelease:
    "ICU Lock: the held bed was released after a long GPS silence. The hospital has been notified.",
  lockExpired:
    "ICU Lock: the held bed expired because the ambulance did not arrive in time.",
});
