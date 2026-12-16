import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { makePool } from "../domain/pools.js";

/**
 * Seed builders and route geometry for the simulator (AGENT.md §17).
 *
 * Two seeding modes, exactly as §17.1/§17.2 describe:
 *   - story mode (`SIMULATOR=true`): hospitals come from `scenarios/world.json`
 *     at fixed coordinates on the NH-16 corridor;
 *   - plain mode: hospitals come from `data/seed.config.json`, placed at
 *     kilometre offsets relative to `SEED_CENTER` so a real phone at the venue
 *     is inside the lock window of the nearest hospital.
 *
 * Everything here is deterministic except the verified-at defaults, which are
 * anchored to the boot/reset instant by the caller.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export const WORLD_PATH = path.join(repoRoot, "scenarios", "world.json");
export const STORY_PATH = path.join(repoRoot, "scenarios", "story.json");
export const SEED_CONFIG_PATH = path.join(repoRoot, "data", "seed.config.json");
export const ROUTES_DIR = path.join(repoRoot, "data", "routes");
export const SEED_LOCAL_PATH = path.join(repoRoot, "data", "seed.local.json");

export function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

export function loadWorld(worldPath = WORLD_PATH) {
  return readJson(worldPath);
}

export function loadStory(storyPath = STORY_PATH) {
  return readJson(storyPath);
}

export function loadSeedConfig(seedPath = SEED_CONFIG_PATH) {
  return readJson(seedPath);
}

/** Pools for the store: every template pool becomes a makePool record. */
function toPools(templatePools, verifiedAt) {
  const pools = {};
  for (const [bedClass, pool] of Object.entries(templatePools ?? {})) {
    const agoMin = Number.isFinite(pool.verifiedAgoMin) ? pool.verifiedAgoMin : 0;
    pools[bedClass] = makePool({
      bedClass,
      capacity: pool.capacity,
      occupied: pool.occupied ?? 0,
      locked: pool.locked ?? 0,
      verifiedAt: verifiedAt - agoMin * 60_000,
      verifiedBy: "NODAL",
    });
  }
  return pools;
}

/** Story-mode hospitals from `scenarios/world.json`, verified at `now`. */
export function hospitalsFromWorld(world, now) {
  return (world.hospitals ?? []).map((hospital) => ({
    id: hospital.id,
    name: hospital.name,
    type: hospital.type ?? null,
    capabilities: [...(hospital.capabilities ?? [])],
    coordinates: { lat: hospital.coordinates.lat, lng: hospital.coordinates.lng },
    sisterHospitalId: hospital.sisterHospitalId ?? null,
    pools: toPools(hospital.pools, now),
  }));
}

/** ~111.19 km per degree of latitude; longitude scaled by cos(lat). */
function offsetKmToLatLng(center, { east = 0, north = 0 }) {
  const latKm = 111.19;
  const lngKm = 111.19 * Math.cos((center.lat * Math.PI) / 180);
  return {
    lat: center.lat + north / latKm,
    lng: center.lng + east / lngKm,
  };
}

/** Plain-mode hospitals from `data/seed.config.json`, relative to a centre. */
export function hospitalsFromSeedConfig(seedConfig, { center, now }) {
  const origin = center ?? seedConfig.defaultCenter ?? { lat: 22.58, lng: 88.3 };
  return (seedConfig.hospitals ?? []).map((hospital) => ({
    id: hospital.id,
    name: hospital.name,
    type: hospital.type ?? null,
    capabilities: [...(hospital.capabilities ?? [])],
    coordinates: offsetKmToLatLng(origin, hospital.offsetKm ?? {}),
    sisterHospitalId: hospital.sisterHospitalId ?? null,
    pools: toPools(hospital.pools, now),
  }));
}

/* --------------------------------------------------------------------------
   Route geometry. `data/routes/<id>.json` holds real road polylines fetched
   once with `npm run routes:fetch`; the committed files are waypoint
   polylines, which the engine treats identically (it only ever reads
   positions and straight-line haversine distances).
   ------------------------------------------------------------------------ */

export function haversineKm(a, b) {
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function loadRoute(routeId, routesDir = ROUTES_DIR) {
  const filePath = path.join(routesDir, `${routeId}.json`);
  if (!existsSync(filePath)) return null;
  const parsed = readJson(filePath);
  const points = parsed.points ?? parsed;
  return { routeId, points };
}

export function loadAllRoutes(routesDir = ROUTES_DIR) {
  const routes = {};
  for (const routeId of ["R1", "R1_SHORT", "R2", "R3", "R4", "R5", "R6", "R7"]) {
    const route = loadRoute(routeId, routesDir);
    if (route) routes[routeId] = route;
  }
  return routes;
}

export function routeLengthKm(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += haversineKm(points[i - 1], points[i]);
  return total;
}

/** Position at `distanceKm` along the polyline (clamped to the ends). */
export function pointAtDistance(points, distanceKm) {
  if (!points?.length) return null;
  if (distanceKm <= 0) return { ...points[0] };
  let remaining = distanceKm;
  for (let i = 1; i < points.length; i += 1) {
    const segment = haversineKm(points[i - 1], points[i]);
    if (remaining <= segment) {
      const fraction = segment === 0 ? 0 : remaining / segment;
      return {
        lat: points[i - 1].lat + (points[i].lat - points[i - 1].lat) * fraction,
        lng: points[i - 1].lng + (points[i].lng - points[i - 1].lng) * fraction,
      };
    }
    remaining -= segment;
  }
  return { ...points[points.length - 1] };
}

/** First distance along the route where the straight-line distance to `target` is <= `withinKm`. */
export function distanceWhereWithin(points, target, withinKm) {
  const total = routeLengthKm(points);
  for (let d = 0; d <= total; d += 0.25) {
    if (haversineKm(pointAtDistance(points, d), target) <= withinKm) return d;
  }
  return total;
}
