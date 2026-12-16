/**
 * One fetch wrapper for every role. The token is always a Bearer header, never
 * a query string (AGENT.md §13) — that is also why photos are fetched as blobs
 * in `useAuthorizedImage` instead of an <img src>.
 */

export class ApiError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

async function readBody(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function api(path, { token, method = "GET", body, signal } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`/api${path}`, { method, headers, body: payload, signal });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new ApiError("NETWORK", 0);
  }

  const parsed = await readBody(response);
  if (!response.ok) {
    throw new ApiError(parsed?.error ?? `HTTP_${response.status}`, response.status);
  }
  return parsed;
}

export const getHealth = () => api("/health");

/* --- auth ---------------------------------------------------------------- */

export const loginHospital = (hospitalId, pin) =>
  api("/hospital/login", { method: "POST", body: { hospitalId, pin } });

export const loginAdmin = (pin) =>
  api("/admin/login", { method: "POST", body: { pin } });

export const getRegisteredAmbulances = () => api("/ambulance/vehicles");

export const enterAmbulance = (ambulanceId) =>
  api("/ambulance/enter", { method: "POST", body: { ambulanceId } });

/* --- ambulance ----------------------------------------------------------- */

export const getAmbulanceState = (token) => api("/state", { token });

export const createRequest = (token, body) =>
  api("/requests", { token, method: "POST", body });

export const getRequest = (token, id, signal) =>
  api(`/requests/${id}`, { token, signal });

export const pingRequest = (token, id, body) =>
  api(`/requests/${id}/ping`, { token, method: "POST", body });

export const cancelRequest = (token, id) =>
  api(`/requests/${id}/cancel`, { token, method: "POST", body: {} });

export const uploadSlip = (token, id, file) => {
  const form = new FormData();
  form.append("photo", file, file.name || "slip.jpg");
  return api(`/requests/${id}/photo`, { token, method: "POST", body: form });
};

export const simulateAmbulanceLock = (token, id) =>
  api(`/sim/ambulance-lock/${id}`, { token, method: "POST", body: {} });

export const simulateAmbulanceArrive = (token, id) =>
  api(`/sim/ambulance-arrive/${id}`, { token, method: "POST", body: {} });

export const simulateAmbulanceReset = (token) =>
  api("/sim/ambulance-reset", { token, method: "POST", body: {} });

/* --- hospital ------------------------------------------------------------ */

export const getHospitalState = (token) => api("/state", { token });

export const acceptOffer = (token, id) =>
  api(`/hospital/offers/${id}/accept`, { token, method: "POST", body: {} });

export const lockRequest = (token, id) =>
  api(`/hospital/requests/${id}/lock`, { token, method: "POST", body: {} });

export const rejectOffer = (token, id) =>
  api(`/hospital/offers/${id}/reject`, { token, method: "POST", body: {} });

export const erFull = (token, id, sisterHospitalId) =>
  api(`/hospital/requests/${id}/er-full`, {
    token,
    method: "POST",
    body: { sisterHospitalId },
  });

export const keepLock = (token, id) =>
  api(`/hospital/requests/${id}/keep-lock`, { token, method: "POST", body: {} });

export const releaseLock = (token, id) =>
  api(`/hospital/requests/${id}/release`, { token, method: "POST", body: {} });

export const simulateHospitalExpire = (token, id) =>
  api(`/sim/hospital-expire/${id}`, { token, method: "POST", body: {} });

export const verifyPool = (token, bedClass) =>
  api(`/hospital/pools/${bedClass}/verify`, { token, method: "POST", body: {} });

export const adjustPool = (token, bedClass, delta) =>
  api(`/hospital/pools/${bedClass}/adjust`, {
    token,
    method: "POST",
    body: { delta },
  });

export const setPool = (token, bedClass, capacity, occupied) =>
  api(`/hospital/pools/${bedClass}/set`, {
    token,
    method: "POST",
    body: { capacity, occupied },
  });

export const scanPass = (token, pass) =>
  api("/gate/scan", { token, method: "POST", body: { pass } });

/** Fetch a photo with the Bearer header. Returns a blob URL or null. */
export async function fetchPhoto(token, requestId, signal) {
  let response;
  try {
    response = await fetch(`/api/hospital/offers/${requestId}/photo`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    return null;
  }
  if (!response.ok) return null;
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}
