/**
 * GPS replay for the hero phone (AGENT.md §17.2). A real GPS at the venue
 * cannot drive 50 km, so when the QR carries `?replay=R1` (and the server
 * runs with SIMULATOR=true, which is the only way /api/sim/replay exists)
 * the phone's position is replayed along the route polyline at 40 km/h of
 * world time. Pings are real API calls with world-clock timestamps, so ETA,
 * the lock window and the jump guard all see a plausible ambulance; only
 * the coordinates come from the replay.
 */

function haversineKm(a, b) {
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function pointAtDistance(points, distanceKm) {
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

export function replayRouteFromUrl(url = window.location.href) {
  try {
    return new URL(url).searchParams.get("replay");
  } catch {
    return null;
  }
}

/**
 * Loads a route from the simulator endpoint and tracks replay progress.
 * Returns null when replay is unavailable (simulator off, route missing,
 * offline) so callers fall back to real geolocation.
 */
export async function createReplay(routeId) {
  if (!routeId) return null;
  let data;
  try {
    const response = await fetch(`/api/sim/replay/${encodeURIComponent(routeId)}`);
    if (!response.ok) return null;
    data = await response.json();
  } catch {
    return null;
  }
  const points = data?.points;
  if (!Array.isArray(points) || points.length < 2) return null;

  const speedKmh = Number.isFinite(data.speedKmh) ? data.speedKmh : 40;
  const scenarioSpeed =
    Number.isFinite(data.scenarioSpeed) && data.scenarioSpeed > 0 ? data.scenarioSpeed : 1;
  let startRealMs = Date.now();

  return {
    routeId,
    reset() {
      startRealMs = Date.now();
    },
    points() {
      return points;
    },
    position() {
      const elapsedRealMs = Date.now() - startRealMs;
      const worldElapsedHours = (elapsedRealMs * scenarioSpeed) / 3_600_000;
      return pointAtDistance(points, speedKmh * worldElapsedHours);
    },
    /** World-clock timestamp for pings: start + elapsed x scenario speed. */
    ts() {
      return Math.round(startRealMs + (Date.now() - startRealMs) * scenarioSpeed);
    },
  };
}
