import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Shared helpers for the operator scripts in this folder. Scripts load
 * `.env` through dotenv first (a static import in each script), then import
 * the server config singleton dynamically so a bad environment fails with the
 * same readable message as `npm start`.
 */

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SEED_LOCAL_PATH = path.join(repoRoot, "data", "seed.local.json");

export async function loadConfig() {
  const { config } = await import("../server/src/config.js");
  return config;
}

export function loadSeedLocal() {
  if (!existsSync(SEED_LOCAL_PATH)) return null;
  return JSON.parse(readFileSync(SEED_LOCAL_PATH, "utf8"));
}

export function baseUrl() {
  return (
    process.env.SCRIPT_BASE_URL ??
    `http://127.0.0.1:${process.env.PORT?.trim() || "3000"}`
  ).replace(/\/$/, "");
}

export async function api(method, routePath, { token, body } = {}) {
  const response = await fetch(`${baseUrl()}${routePath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const parsed = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(`${method} ${routePath} -> ${response.status} ${parsed?.error ?? ""}`.trim());
    error.status = response.status;
    error.code = parsed?.error ?? "HTTP_ERROR";
    throw error;
  }
  return parsed;
}

export async function loginHospital(seed, hospitalId) {
  const pin = seed.hospitalPins?.[hospitalId];
  if (!pin) throw new Error(`No PIN for ${hospitalId} in data/seed.local.json - run npm run reset`);
  const session = await api("POST", "/api/hospital/login", { body: { hospitalId, pin } });
  return session.token;
}

export async function loginAdmin(seed) {
  if (!seed.adminPin) throw new Error("No admin PIN in data/seed.local.json - run npm run reset");
  const session = await api("POST", "/api/admin/login", { body: { pin: seed.adminPin } });
  return session.token;
}

export function ambulanceTokenFor(seed, configPromiseReg) {
  return seed.vehicles?.find((v) => v.reg === configPromiseReg)?.token ?? null;
}

export function requireSeed() {
  const seed = loadSeedLocal();
  if (!seed) {
    console.error("No data/seed.local.json yet. Run `npm run reset` first, then start the server with `npm start`.");
    process.exit(1);
  }
  return seed;
}
