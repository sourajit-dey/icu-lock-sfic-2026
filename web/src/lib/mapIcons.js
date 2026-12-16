import L from "leaflet";

/**
 * Embedded ambulance icon data URI (rendered crisp at any DPI, works offline
 * without external CDN dependencies) and Leaflet DivIcons for Swasthya Bhawan
 * and the ambulance mini-map.
 */
const AMBULANCE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 28" width="36" height="28">
  <rect x="13" y="2" width="10" height="3.5" rx="1.5" fill="#0066cc"/>
  <path d="M3 8a3 3 0 0 1 3-3h16a2 2 0 0 1 2 2v14H3V8Z" fill="#ffffff" stroke="#1d1d1f" stroke-width="2"/>
  <path d="M24 9h5.5l3.5 4.8V21h-9V9Z" fill="#eaf3ff" stroke="#1d1d1f" stroke-width="2" stroke-linejoin="round"/>
  <rect x="25.5" y="11" width="4.5" height="3.5" rx="0.8" fill="#0066cc"/>
  <path d="M12.5 9.5v7M9 13h7" stroke="#d70015" stroke-width="2.6" stroke-linecap="round"/>
  <circle cx="9.5" cy="22.5" r="3.2" fill="#1d1d1f" stroke="#ffffff" stroke-width="1.5"/>
  <circle cx="27.5" cy="22.5" r="3.2" fill="#1d1d1f" stroke="#ffffff" stroke-width="1.5"/>
</svg>`;

export const AMBULANCE_IMG_SRC = `data:image/svg+xml;utf8,${encodeURIComponent(AMBULANCE_SVG)}`;

export function makeAmbulanceIcon({ label, simulated = false, alert = false, tone = null } = {}) {
  const palette = {
    bad: "#d70015",
    warn: "#c93400",
    ok: "#248a3d",
    info: "#0066cc",
    sim: "#0d6e52",
  };
  const pillBg = alert
    ? palette.bad
    : tone && palette[tone]
      ? palette[tone]
      : simulated
        ? palette.sim
        : palette.info;
  const border = pillBg;
  const tag = label
    ? `<span style="margin-top:2px;background:${pillBg};color:#ffffff;padding:1px 6px;border-radius:999px;font-family:system-ui,sans-serif;font-size:11px;font-weight:600;line-height:16px;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,0.28);">${label}</span>`
    : "";

  return L.divIcon({
    className: "",
    // iconSize [0,0] avoids double offset with CSS transform; vehicle badge centers directly on [lat, lng].
    html: `<div style="position:relative;display:inline-flex;flex-direction:column;align-items:center;transform:translate(-50%,-15px);">
      <div style="width:36px;height:30px;background:#ffffff;border:2px solid ${border};border-radius:10px;padding:3px 4px;box-shadow:0 2px 6px rgba(0,0,0,0.25);display:flex;align-items:center;justify-content:center;">
        <img src="${AMBULANCE_IMG_SRC}" alt="Ambulance" style="width:26px;height:20px;display:block;" />
      </div>
      ${tag}
    </div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

export function makeHospitalIcon({ name, vacant = 0, locked = 0 } = {}) {
  const freeColor = vacant > 0 ? "#248a3d" : "#d70015";
  const shortLabel = name ? `${name} · ${vacant} free${locked ? ` (${locked} locked)` : ""}` : `${vacant} free`;

  return L.divIcon({
    className: "",
    // Anchors the bottom-center tip of the H square right onto [hospital.lat, hospital.lng].
    html: `<div style="position:relative;display:inline-flex;flex-direction:column;align-items:center;gap:3px;transform:translate(-50%,-100%);">
      <span style="background:#1d1d1f;color:#ffffff;padding:2px 7px;border-radius:6px;font-family:system-ui,sans-serif;font-size:11px;font-weight:600;line-height:15px;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.28);">
        <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${freeColor};margin-right:5px;vertical-align:middle;"></span>${shortLabel}
      </span>
      <span style="width:24px;height:24px;border-radius:6px;background:#ffffff;border:2px solid ${freeColor};color:#d70015;font-family:system-ui,sans-serif;font-size:13px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 5px rgba(0,0,0,0.25);">H</span>
    </div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function approxDistKm(a, b) {
  const dLat = (b.lat - a.lat) * 111.19;
  const dLng = (b.lng - a.lng) * 111.19 * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

/**
 * Projects `ambulancePos` onto the closest road segment of `routePts` and
 * returns the exact remaining road polyline all the way to `destinationCoords`.
 * Falls back to a direct line if `routePts` does not belong to the active
 * corridor or destination (e.g. ER Full handoff to a different hospital).
 */
export function remainingRouteLatLngs(ambulancePos, routePts, destinationCoords) {
  const hasPos = Number.isFinite(ambulancePos?.lat) && Number.isFinite(ambulancePos?.lng);
  const hasDest =
    Number.isFinite(destinationCoords?.lat) && Number.isFinite(destinationCoords?.lng);

  if (Array.isArray(routePts) && routePts.length >= 2) {
    const routeEnd = routePts[routePts.length - 1];
    const destMatchesRoute = !hasDest || approxDistKm(routeEnd, destinationCoords) <= 1.5;

    if (destMatchesRoute) {
      let bestSeg = 0;
      let bestDist2 = Infinity;

      if (hasPos) {
        const cosLat = Math.cos((ambulancePos.lat * Math.PI) / 180);
        for (let i = 0; i < routePts.length - 1; i += 1) {
          const p = routePts[i];
          const q = routePts[i + 1];
          const ax = (p.lng - ambulancePos.lng) * cosLat;
          const ay = p.lat - ambulancePos.lat;
          const bx = (q.lng - p.lng) * cosLat;
          const by = q.lat - p.lat;
          const len2 = bx * bx + by * by;
          const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * bx + ay * by) / len2)) : 0;
          const px = ax + bx * t;
          const py = ay + by * t;
          const d2 = px * px + py * py;
          if (d2 < bestDist2) {
            bestDist2 = d2;
            bestSeg = i;
          }
        }

        const nearestKm = Math.sqrt(bestDist2) * 111.19;
        if (nearestKm > 1.5 && hasDest) {
          return [
            [ambulancePos.lat, ambulancePos.lng],
            [destinationCoords.lat, destinationCoords.lng],
          ];
        }
      }

      const sliced = routePts.slice(bestSeg + 1).map((p) => [p.lat, p.lng]);
      const out = hasPos ? [[ambulancePos.lat, ambulancePos.lng], ...sliced] : sliced;
      if (hasDest) out.push([destinationCoords.lat, destinationCoords.lng]);
      return out;
    }
  }

  if (hasPos && hasDest) {
    return [
      [ambulancePos.lat, ambulancePos.lng],
      [destinationCoords.lat, destinationCoords.lng],
    ];
  }
  return null;
}
