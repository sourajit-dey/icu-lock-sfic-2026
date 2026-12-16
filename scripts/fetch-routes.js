import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { repoRoot } from "./_lib.js";

/**
 * `npm run routes:fetch` (AGENT.md §17.2): fetches real road polylines from
 * the OSRM public router for every route in data/routes/requests.json and
 * writes data/routes/<id>.json. Run once at dev time and commit the result;
 * no internet is needed at runtime (the venue Wi-Fi only has to serve map
 * tiles, and even those have a grid fallback). A route that cannot be
 * fetched keeps its committed waypoint polyline.
 */

const requestsPath = path.join(repoRoot, "data", "routes", "requests.json");
const spec = JSON.parse(readFileSync(requestsPath, "utf8"));
const routerBase = spec.router ?? "https://router.project-osrm.org/route/v1/driving";

function coordsParam(points) {
  return points.map((p) => `${p.lng},${p.lat}`).join(";");
}

for (const route of spec.routes ?? []) {
  const points = [route.from, ...(route.via ?? []), route.to];
  const url = `${routerBase}/${coordsParam(points)}?overview=full&geometries=geojson`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const coordinates = data?.routes?.[0]?.geometry?.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) {
      throw new Error("no geometry in OSRM response");
    }
    const roadPoints = coordinates.map(([lng, lat]) => ({ lat, lng }));
    const out = {
      routeId: route.routeId,
      from: route.fromLabel ?? "OSRM route start",
      to: route.toLabel ?? "OSRM route end",
      source: "OSRM road geometry (npm run routes:fetch)",
      points: roadPoints,
    };
    writeFileSync(
      path.join(repoRoot, "data", "routes", `${route.routeId}.json`),
      JSON.stringify(out, null, 2),
      "utf8",
    );
    console.log(`${route.routeId}: ${roadPoints.length} road points`);
  } catch (error) {
    console.log(`${route.routeId}: fetch failed (${error.message}) - kept committed polyline`);
  }
}
