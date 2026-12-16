import { useEffect, useState } from "react";
import { MapContainer, Marker, Polyline, TileLayer, Tooltip, useMap } from "react-leaflet";

import SmoothMarker from "../components/SmoothMarker.jsx";
import {
  makeAmbulanceIcon,
  makeHospitalIcon,
  remainingRouteLatLngs,
} from "../lib/mapIcons.js";

/**
 * The mini-map on waiting and pass screens. Uses realistic Google-style street
 * tiles with OSM and grid fallbacks, renders a smoothly gliding ambulance
 * icon, hospital pin, and 2-layer Google-style road polyline to destination.
 */
function Fit({ points }) {
  const map = useMap();
  const key = points.map((point) => `${point[0].toFixed(5)},${point[1].toFixed(5)}`).join("|");

  useEffect(() => {
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView(points[0], 14, { animate: false });
      return;
    }
    map.fitBounds(points, { padding: [32, 32], maxZoom: 15, animate: false });
  }, [key, map]);

  return null;
}

export default function AmbulanceMap({
  ambulance,
  hospital,
  route = null,
  height = 190,
  labels = {},
  className,
}) {
  const [tileMode, setTileMode] = useState("google");

  const hasAmbulance =
    Number.isFinite(ambulance?.lat) && Number.isFinite(ambulance?.lng);
  const hasHospital =
    Number.isFinite(hospital?.coordinates?.lat) &&
    Number.isFinite(hospital?.coordinates?.lng);

  const routePositions = remainingRouteLatLngs(
    hasAmbulance ? ambulance : null,
    route,
    hasHospital ? hospital.coordinates : null,
  );

  const points = [];
  if (hasAmbulance) points.push([ambulance.lat, ambulance.lng]);
  if (hasHospital) points.push([hospital.coordinates.lat, hospital.coordinates.lng]);

  if (points.length === 0 && (!routePositions || routePositions.length === 0)) {
    return (
      <div className={className} style={{ height }}>
        <div className="map-empty" style={{ height }}>
          <span className="meta">{labels.empty ?? "Waiting for GPS"}</span>
        </div>
      </div>
    );
  }

  const fitPoints = [
    ...points,
    ...(routePositions?.length ? [routePositions[0], routePositions[routePositions.length - 1]] : []),
  ];

  return (
    <div
      className={className}
      style={{
        height,
        backgroundColor: "#f5f5f7",
        backgroundImage:
          tileMode === "grid"
            ? "linear-gradient(to right, #e8e8ed 1px, transparent 1px), linear-gradient(to bottom, #e8e8ed 1px, transparent 1px)"
            : undefined,
        backgroundSize: tileMode === "grid" ? "24px 24px" : undefined,
      }}
    >
      <MapContainer
        center={fitPoints[0]}
        zoom={14}
        style={{ height: "100%", width: "100%", background: "transparent" }}
        scrollWheelZoom={false}
        attributionControl={false}
      >
        {tileMode === "google" ? (
          <TileLayer
            key="google"
            url="https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}"
            subdomains="0123"
            maxZoom={20}
            eventHandlers={{ tileerror: () => setTileMode("osm") }}
          />
        ) : null}
        {tileMode === "osm" ? (
          <TileLayer
            key="osm"
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            subdomains="abc"
            maxZoom={19}
            eventHandlers={{ tileerror: () => setTileMode("grid") }}
          />
        ) : null}

        {routePositions && routePositions.length >= 2 ? (
          <>
            <Polyline
              positions={routePositions}
              pathOptions={{
                color: "#0b57d0",
                weight: 7,
                opacity: 0.85,
                lineCap: "round",
                lineJoin: "round",
              }}
            />
            <Polyline
              positions={routePositions}
              pathOptions={{
                color: "#4285f4",
                weight: 4.5,
                opacity: 1,
                lineCap: "round",
                lineJoin: "round",
              }}
            />
          </>
        ) : null}

        {hasHospital ? (
          <Marker
            position={[hospital.coordinates.lat, hospital.coordinates.lng]}
            icon={makeHospitalIcon({
              name: hospital.name ?? labels.hospital ?? "Hospital",
              vacant: Object.values(hospital.pools ?? {}).reduce((s, p) => s + (p.vacant ?? 0), 0),
            })}
          >
            <Tooltip>{hospital.name ?? labels.hospital ?? "Hospital"}</Tooltip>
          </Marker>
        ) : null}

        {hasAmbulance ? (
          <SmoothMarker
            position={[ambulance.lat, ambulance.lng]}
            durationMs={2100}
            icon={makeAmbulanceIcon({ label: "Ambulance" })}
          >
            <Tooltip>{labels.ambulance ?? "Ambulance"}</Tooltip>
          </SmoothMarker>
        ) : null}

        <Fit points={fitPoints} />
      </MapContainer>
    </div>
  );
}
