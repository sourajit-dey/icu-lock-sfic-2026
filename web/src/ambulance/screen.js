/**
 * The ambulance state machine as a pure mapping. P6's acceptance is that every
 * server state is reachable at 360 px, so the mapping is tested without React.
 */
export const SCREEN = Object.freeze({
  CONSENT: "CONSENT",
  CAMERA: "CAMERA",
  BED_TYPE: "BED_TYPE",
  WAITING: "WAITING",
  PASS: "PASS",
  DESTINATION_CHANGED: "DESTINATION_CHANGED",
  NO_BED: "NO_BED",
  ARRIVED: "ARRIVED",
});

export const ACTIVE_STATES = Object.freeze(["CREATED", "OFFERED", "PRE_ACCEPTED", "LOCKED"]);

const NO_BED_STATES = new Set(["REJECTED_ALL", "EXPIRED", "CANCELLED", "DIVERTED"]);

export function screenForRequest(request) {
  if (!request) return null;
  if (request.state === "LOCKED") return SCREEN.PASS;
  if (request.state === "OCCUPIED") return SCREEN.ARRIVED;
  if (NO_BED_STATES.has(request.state)) return SCREEN.NO_BED;
  return SCREEN.WAITING;
}

export function isActiveState(state) {
  return ACTIVE_STATES.includes(state);
}

/**
 * ER Full moves the destination while the request is back to `OFFERED`. The
 * screen is shown once per handoff; `dismissedErFullAt` is the timestamp the
 * driver already acknowledged.
 */
export function shouldShowDestinationChanged(request, dismissedErFullAt) {
  return Boolean(
    request &&
      request.state === "OFFERED" &&
      request.erFullAt &&
      request.erFullAt !== dismissedErFullAt,
  );
}

export function hospitalFor(request, hospitals) {
  if (!request?.acceptedHospitalId || !Array.isArray(hospitals)) return null;
  return hospitals.find((hospital) => hospital.id === request.acceptedHospitalId) ?? null;
}

export function noBedState(request) {
  return request?.state ?? "REJECTED_ALL";
}
