export const BED_CLASSES = ["L3_VENT", "L2_ICU", "SISTER_QUOTA"];

export const CAPABILITIES = [
  { code: "NEURO_CT", key: "bed.NEURO_CT" },
  { code: "CARDIAC_CATH", key: "bed.CARDIAC_CATH" },
];

export function bedClassLabel(code, t) {
  return t(`bed.${code}`);
}

export function capabilityLabel(code, t) {
  if (!code) return t("bed.none");
  return t(`bed.${code}`);
}

export function formatEta(etaMin, t) {
  if (!Number.isFinite(etaMin)) return t("waiting.etaUnknown");
  const rounded = etaMin < 10 ? Math.round(etaMin * 10) / 10 : Math.round(etaMin);
  return `${rounded} ${t("common.min")}`;
}

export function formatDistance(km, t) {
  if (!Number.isFinite(km)) return null;
  const rounded = km < 10 ? Math.round(km * 10) / 10 : Math.round(km);
  return `${rounded} ${t("common.km")}`;
}

export function stateTone(state) {
  if (state === "LOCKED") return "ok";
  if (state === "PRE_ACCEPTED") return "info";
  if (state === "OFFERED" || state === "CREATED") return "warn";
  if (state === "OCCUPIED") return "ok";
  return "bad";
}

export function stateLabel(state, t) {
  const labels = {
    CREATED: t("waiting.offered"),
    OFFERED: t("waiting.offered"),
    PRE_ACCEPTED: t("waiting.pre"),
    LOCKED: t("waiting.locked"),
    OCCUPIED: t("arrived.title"),
    EXPIRED: t("noBed.EXPIRED.title"),
    CANCELLED: t("noBed.CANCELLED.title"),
    DIVERTED: t("noBed.DIVERTED.title"),
    REJECTED_ALL: t("noBed.REJECTED_ALL.title"),
  };
  return labels[state] ?? state;
}

export function formatError(error, t) {
  if (!error) return null;
  const code = typeof error === "string" ? error : error.code;
  if (!code) return t("error.generic");
  if (code === "NETWORK") return t("error.network");
  if (code === "UNAUTHORIZED" || code === "AUTH_EXPIRED") return t("error.invalidToken");
  return t(`error.${code}`) === `error.${code}` ? t("error.generic") : t(`error.${code}`);
}

export function shortId(id) {
  if (typeof id !== "string" || id.length === 0) return "----";
  return id.replace(/-/g, "").slice(0, 6).toUpperCase();
}

/** Straight-line distance, used only as a label beside the server ETA. */
export function haversineKm(a, b) {
  if (!a || !b) return null;
  if (![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) return null;
  const toRad = (value) => (value * Math.PI) / 180;
  const earth = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function mapsUrl(hospital) {
  if (!hospital?.coordinates) return null;
  const { lat, lng } = hospital.coordinates;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
}
