import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, Marker, Polyline, TileLayer, Tooltip, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";

import { AlertRow, Banner, BigButton, Icon } from "../../components";
import SmoothMarker from "../../components/SmoothMarker.jsx";
import { api, getHealth, loginAdmin } from "../../lib/api.js";
import { useNow } from "../../lib/clock.js";
import {
  makeAmbulanceIcon,
  makeHospitalIcon,
  remainingRouteLatLngs,
} from "../../lib/mapIcons.js";
import { useSocket } from "../../lib/useSocket.js";

/**
 * Swasthya Bhawan admin (§16.3): live map (about 60% width) with every
 * hospital pin and every active ambulance, right-column tabs
 * Ambulances | Beds | Alerts, and the audit panel along the bottom.
 * Read-only on bed counts; the only writes are Play/Pause/Reset of the
 * simulator story and anchoring the audit chain. Admin payloads never
 * contain vitals or photos (server presenters redact them).
 */

const TOKEN_KEY = "icu-admin-token";
const BED_CLASS_LABELS = { L3_VENT: "L3 Vent", L2_ICU: "L2 ICU", SISTER_QUOTA: "Sister" };

function storedToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function alertText(alert) {
  switch (alert.type) {
    case "STALE_COUNT":
      return `${alert.hospitalId} ${BED_CLASS_LABELS[alert.bedClass] ?? alert.bedClass} count stale (${alert.ageMin ?? "?"} min since verified)`;
    case "SILENT_AMBULANCE":
      return `${alert.requestId ?? "Ambulance"} has gone silent`;
    case "GPS_ANOMALY":
      return `${alert.requestId ?? "Ambulance"} GPS jump detected`;
    case "LOCK_EXPIRING":
      return `Lock for ${alert.requestId ?? "a request"} expires within 5 minutes`;
    case "ER_FULL":
      return `ER Full handoff at ${alert.hospitalId ?? "a hospital"} in the last 30 minutes`;
    case "REJECTED_ALL":
      return `Request ${alert.requestId ?? ""} ended with no bed`;
    default:
      return alert.type;
  }
}

function FitAdminMap({ hospitals, ambulances }) {
  const map = useMap();
  const fittedRef = useRef(false);

  useEffect(() => {
    if (fittedRef.current) return;
    const pts = [];
    for (const h of hospitals) {
      if (Number.isFinite(h?.coordinates?.lat) && Number.isFinite(h?.coordinates?.lng)) {
        pts.push([h.coordinates.lat, h.coordinates.lng]);
      }
    }
    for (const a of ambulances) {
      if (Number.isFinite(a?.lastPing?.lat) && Number.isFinite(a?.lastPing?.lng)) {
        pts.push([a.lastPing.lat, a.lastPing.lng]);
      }
    }
    if (pts.length >= 2) {
      map.fitBounds(pts, { padding: [48, 48], maxZoom: 13, animate: false });
      fittedRef.current = true;
    }
  }, [map, hospitals, ambulances]);

  return null;
}

function formatAckSummary(ambulance, hospitalById, now) {
  const pending = (ambulance.offers ?? []).filter((o) => o.status === "PENDING");
  if (ambulance.state === "OFFERED") {
    const names = pending.map((o) => o.hospitalId).join(", ");
    const soonest = pending
      .map((o) => (o.deadlineAt ? Date.parse(o.deadlineAt) : Infinity))
      .reduce((min, v) => Math.min(min, v), Infinity);
    const secLeft = Number.isFinite(soonest) ? Math.max(0, Math.ceil((soonest - now) / 1000)) : null;
    return `Waiting ACK (${names || pending.length})${secLeft !== null ? ` · ${secLeft}s` : ""}`;
  }
  const destName =
    hospitalById[ambulance.acceptedHospitalId]?.name ?? ambulance.acceptedHospitalId ?? "-";
  if (ambulance.state === "PRE_ACCEPTED") {
    return `ACK by ${destName} (awaiting lock)`;
  }
  if (ambulance.state === "LOCKED") {
    return `Locked at ${destName}`;
  }
  return ambulance.state;
}

export default function AdminPage() {
  const [token, setToken] = useState(storedToken);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);
  const [audit, setAudit] = useState(null);
  const [verifyResult, setVerifyResult] = useState(null);
  const [tab, setTab] = useState("ambulances");
  const [selected, setSelected] = useState(null);
  const [tileMode, setTileMode] = useState("google");
  const [simOn, setSimOn] = useState(false);
  const [routeMap, setRouteMap] = useState({});
  const [adminPin, setAdminPin] = useState(null);
  const refetchTimer = useRef(null);
  const now = useNow(1000);

  const loadOverview = useCallback(async () => {
    if (!token) return;
    const overview = await api("/admin/overview", { token });
    setData(overview);
  }, [token]);

  const loadAudit = useCallback(async () => {
    if (!token) return;
    const result = await api("/admin/audit", { token });
    setAudit(result);
  }, [token]);

  const loadAdminPin = useCallback(async () => {
    try {
      const res = await fetch("/api/pins");
      if (res.ok) {
        const body = await res.json();
        setAdminPin(body.adminPin ?? null);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadAdminPin();
  }, [loadAdminPin]);

  const scheduleRefetch = useCallback(() => {
    if (refetchTimer.current) return;
    refetchTimer.current = setTimeout(() => {
      refetchTimer.current = null;
      loadOverview().catch(() => {});
      loadAudit().catch(() => {});
    }, 300);
  }, [loadOverview, loadAudit]);

  useEffect(() => {
    if (!token) return;
    loadOverview().catch((failure) => {
      if (failure?.status === 401 || failure?.code === "UNAUTHORIZED") {
        sessionStorage.removeItem(TOKEN_KEY);
        setToken(null);
      } else setError(failure?.code ?? "NETWORK");
    });
    loadAudit().catch(() => {});
    getHealth()
      .then((health) => {
        const on = Boolean(health?.simulator);
        setSimOn(on);
        if (on) {
          api("/sim/routes", { token })
            .then((res) => setRouteMap(res?.routes ?? {}))
            .catch(() => {});
        }
      })
      .catch(() => setSimOn(false));
  }, [token, loadOverview, loadAudit]);

  const handlers = useMemo(
    () => ({
      "state:snapshot": (payload) => {
        if (payload?.role === "ADMIN") setData(payload);
      },
      "request:updated": scheduleRefetch,
      "ambulance:moved": (movement) => {
        if (!movement?.requestId || !movement?.lastPing) return;
        setData((current) => {
          if (!current) return current;
          const nextAmbulances = (current.ambulances ?? []).map((amb) =>
            amb.id === movement.requestId
              ? {
                  ...amb,
                  state: movement.state ?? amb.state,
                  acceptedHospitalId: movement.acceptedHospitalId ?? amb.acceptedHospitalId,
                  etaMin: movement.etaMin ?? amb.etaMin,
                  lastPing: movement.lastPing,
                  anomalyFlag: movement.anomalyFlag ?? amb.anomalyFlag,
                }
              : amb,
          );
          return { ...current, ambulances: nextAmbulances };
        });
      },
      "offer:new": scheduleRefetch,
      "offer:cancelled": scheduleRefetch,
      "pool:updated": scheduleRefetch,
      "alert:new": scheduleRefetch,
      "watchdog:prompt": scheduleRefetch,
      "audit:appended": scheduleRefetch,
      "auth:expired": () => {
        sessionStorage.removeItem(TOKEN_KEY);
        setToken(null);
      },
    }),
    [scheduleRefetch],
  );

  useSocket({ token, handlers, enabled: Boolean(token) });

  async function onLogin(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session = await loginAdmin(pin.trim());
      sessionStorage.setItem(TOKEN_KEY, session.token);
      setToken(session.token);
      setPin("");
    } catch (failure) {
      setError(failure?.code === "UNAUTHORIZED" ? "Wrong admin PIN" : (failure?.code ?? "NETWORK"));
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken(null);
    setData(null);
    setAudit(null);
  }

  async function verifyChain() {
    setError(null);
    try {
      setVerifyResult(await api("/admin/audit/verify", { token, method: "POST", body: {} }));
    } catch (failure) {
      setError(failure?.code ?? "NETWORK");
    }
  }

  async function anchorNow() {
    setError(null);
    try {
      const result = await api("/admin/audit/anchor", { token, method: "POST", body: {} });
      setVerifyResult((current) =>
        current ? { ...current, anchor: result.anchor } : { ok: true, anchor: result.anchor },
      );
      await loadAudit();
    } catch (failure) {
      setError(failure?.code ?? "NETWORK");
    }
  }

  if (!token) {
    return (
      <main className="hosp-login">
        <form className="hosp-login__card card stack stack--lg" onSubmit={onLogin}>
          <div className="row" style={{ gap: "var(--s-xs)" }}>
            <span className="hosp-logo">
              <Icon name="lock" size={22} />
            </span>
            <div>
              <h1 className="card__title">Swasthya Bhawan admin</h1>
              <p className="meta">ICU Lock · live oversight, read-only on bed counts</p>
            </div>
          </div>
          <Banner tone="proto">
            <strong>Prototype: simulated hospitals.</strong> Do not use this for a real emergency. Call 108.
          </Banner>
          {error ? (
            <Banner tone="bad" icon="warn">
              {error}
            </Banner>
          ) : null}
          <label className="field">
            <span className="field__label">Admin PIN</span>
            <input
              className="input"
              type="password"
              value={pin}
              onChange={(event) => setPin(event.target.value)}
              autoComplete="current-password"
              inputMode="numeric"
              placeholder="6-digit PIN"
              required
            />
          </label>
          {adminPin && (
            <div className="stack" style={{ gap: "var(--s-xs)" }}>
              <BigButton type="button" variant="secondary" block onClick={() => setPin(adminPin)}>
                Autofill Admin PIN
              </BigButton>
            </div>
          )}
          <BigButton as="button" type="submit" variant="primary" block icon="arrow" disabled={busy || !pin.trim()}>
            {busy ? "Signing in..." : "Sign in"}
          </BigButton>
        </form>
      </main>
    );
  }

  const hospitals = data?.hospitals ?? [];
  const ambulances = data?.ambulances ?? [];
  const alerts = data?.alerts ?? [];
  const hospitalById = Object.fromEntries(hospitals.map((h) => [h.id, h]));
  const center = hospitals[0]?.coordinates ?? { lat: 22.58, lng: 88.3 };
  const softHeldFor = (hospitalId, bedClass) =>
    ambulances.filter(
      (a) => a.state === "PRE_ACCEPTED" && a.acceptedHospitalId === hospitalId && a.bedClass === bedClass,
    ).length;
  const sortedAmbulances = [...ambulances].sort((a, b) =>
    String(a.state).localeCompare(String(b.state)),
  );

  return (
    <main style={{ maxWidth: 1440, margin: "0 auto", padding: "var(--s-md)", display: "grid", gap: "var(--s-md)" }}>
      <header className="row row--between">
        <div>
          <h1 style={{ fontSize: "var(--fs-title)", fontWeight: 600 }}>Swasthya Bhawan</h1>
          <p className="meta">Live map of every ambulance and bed · read-only on counts</p>
        </div>
        <BigButton onClick={logout}>Sign out</BigButton>
      </header>

      <Banner tone="proto">
        <strong>Prototype: simulated hospitals.</strong> Do not use this for a real emergency. Call 108.
      </Banner>

      {error ? (
        <Banner tone="bad" icon="warn">
          {error}
        </Banner>
      ) : null}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 3fr) minmax(320px, 2fr)", gap: "var(--s-md)", alignItems: "start" }}>
        <section aria-label="Live map" className="card" style={{ padding: 0, overflow: "hidden" }}>
          {tileMode === "grid" ? (
            <div style={{ padding: "var(--s-lg)" }}>
              <Banner tone="warn" icon="warn">
                Map tiles could not load (venue Wi-Fi?). Showing the grid fallback - positions and counts
                below are still live.
              </Banner>
              <table className="table" style={{ marginTop: "var(--s-md)" }}>
                <thead>
                  <tr>
                    <th>Place</th>
                    <th>Free beds</th>
                  </tr>
                </thead>
                <tbody>
                  {hospitals.map((hospital) => (
                    <tr key={hospital.id}>
                      <td className="table__strong">{hospital.name}</td>
                      <td>
                        {Object.values(hospital.pools ?? {}).reduce((s, p) => s + (p.vacant ?? 0), 0)}
                      </td>
                    </tr>
                  ))}
                  {ambulances.map((ambulance) => (
                    <tr key={ambulance.id}>
                      <td className="table__strong">{ambulance.vehicleReg} (ambulance)</td>
                      <td>{ambulance.state}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <MapContainer
              center={[center.lat, center.lng]}
              zoom={12}
              style={{ height: 560, width: "100%" }}
              attributionControl={false}
            >
              <FitAdminMap hospitals={hospitals} ambulances={ambulances} />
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

              {hospitals.map((hospital) => {
                const poolsList = Object.values(hospital.pools ?? {});
                const totalVacant = poolsList.reduce((s, p) => s + (p.vacant ?? 0), 0);
                const totalLocked = poolsList.reduce((s, p) => s + (p.locked ?? 0), 0);
                return (
                  <Marker
                    key={hospital.id}
                    position={[hospital.coordinates.lat, hospital.coordinates.lng]}
                    icon={makeHospitalIcon({
                      name: hospital.name,
                      vacant: totalVacant,
                      locked: totalLocked,
                    })}
                  >
                    <Tooltip direction="top" offset={[0, -24]}>
                      <span>
                        {hospital.name} · {totalVacant} vacant / {totalLocked} locked
                      </span>
                    </Tooltip>
                  </Marker>
                );
              })}

              {ambulances.map((ambulance) => {
                const position = ambulance.lastPing;
                if (!position) return null;
                const destination = hospitalById[ambulance.acceptedHospitalId];
                const pendingOffers = (ambulance.offers ?? []).filter((o) => o.status === "PENDING");
                const simulated = simOn && ambulance.vehicleReg !== "WB-01";
                const routePts = routeMap[ambulance.vehicleReg];
                const roadPositions = destination
                  ? remainingRouteLatLngs(position, routePts, destination.coordinates)
                  : null;
                const isAlert = Boolean(ambulance.anomalyFlag || ambulance.state === "SILENT");

                let markerTone = simulated ? "sim" : "ok";
                let markerLabel = simulated
                  ? `${ambulance.vehicleReg} · Locked · Sim`
                  : `${ambulance.vehicleReg} · Locked`;

                if (ambulance.state === "OFFERED") {
                  markerTone = "warn";
                  markerLabel = `${ambulance.vehicleReg} · Wait ACK (${pendingOffers.length})`;
                } else if (ambulance.state === "PRE_ACCEPTED") {
                  markerTone = "info";
                  markerLabel = `${ambulance.vehicleReg} · ACK → ${ambulance.acceptedHospitalId}`;
                }

                return (
                  <span key={ambulance.id}>
                    {ambulance.state === "OFFERED"
                      ? pendingOffers.map((offer) => {
                          const cand = hospitalById[offer.hospitalId];
                          if (!cand?.coordinates) return null;
                          return (
                            <Polyline
                              key={`${ambulance.id}-offer-${offer.hospitalId}`}
                              positions={[
                                [position.lat, position.lng],
                                [cand.coordinates.lat, cand.coordinates.lng],
                              ]}
                              pathOptions={{
                                color: "#c93400",
                                weight: 3,
                                opacity: 0.78,
                                dashArray: "6 6",
                              }}
                            />
                          );
                        })
                      : null}

                    {ambulance.state === "PRE_ACCEPTED" && roadPositions && roadPositions.length >= 2 ? (
                      <Polyline
                        positions={roadPositions}
                        pathOptions={{
                          color: "#0066cc",
                          weight: 5,
                          opacity: 0.85,
                          dashArray: "8 6",
                          lineCap: "round",
                        }}
                      />
                    ) : null}

                    {ambulance.state === "LOCKED" && roadPositions && roadPositions.length >= 2 ? (
                      <>
                        {/* Outer Google-Maps-style route border */}
                        <Polyline
                          positions={roadPositions}
                          pathOptions={{
                            color: simulated ? "#084c39" : "#0b57d0",
                            weight: simulated ? 6 : 8,
                            opacity: simulated ? 0.82 : 0.92,
                            lineCap: "round",
                            lineJoin: "round",
                          }}
                        />
                        {/* Inner route fill */}
                        <Polyline
                          positions={roadPositions}
                          pathOptions={{
                            color: simulated ? "#149c68" : "#4285f4",
                            weight: simulated ? 3.5 : 5,
                            opacity: 1,
                            lineCap: "round",
                            lineJoin: "round",
                          }}
                        />
                      </>
                    ) : null}

                    <SmoothMarker
                      position={[position.lat, position.lng]}
                      durationMs={2100}
                      icon={makeAmbulanceIcon({
                        label: markerLabel,
                        simulated,
                        alert: isAlert,
                        tone: markerTone,
                      })}
                      eventHandlers={{ click: () => setSelected(ambulance) }}
                    >
                      <Tooltip>
                        {ambulance.vehicleReg} · {formatAckSummary(ambulance, hospitalById, now)}
                        {simulated ? " · Simulated" : ""} · ETA {ambulance.etaMin ?? "?"} min
                      </Tooltip>
                    </SmoothMarker>
                  </span>
                );
              })}
            </MapContainer>
          )}
          <div className="row" style={{ padding: "var(--s-xs) var(--s-sm)", flexWrap: "wrap" }}>
            {hospitals.map((hospital) => (
              <span key={hospital.id} className="badge badge--neutral">
                <Icon name="pin" size={12} /> {hospital.name}:{" "}
                {Object.entries(hospital.pools ?? {})
                  .map(([bedClass, pool]) => `${BED_CLASS_LABELS[bedClass] ?? bedClass} ${pool.vacant}`)
                  .join(" · ")}
              </span>
            ))}
          </div>
        </section>

        <section className="stack stack--lg" aria-label="Ambulances, beds and alerts">
          <nav className="tabs" role="tablist" aria-label="Admin sections">
            {[
              ["ambulances", `Ambulances (${ambulances.length})`],
              ["beds", "Beds"],
              ["alerts", `Alerts (${alerts.length})`],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                className="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </nav>

          {selected ? (
            <div className="card stack">
              <div className="row row--between">
                <h3 style={{ fontSize: "var(--fs-headline)", fontWeight: 600 }}>{selected.vehicleReg}</h3>
                <BigButton onClick={() => setSelected(null)}>Close</BigButton>
              </div>
              <p className="meta">
                {formatAckSummary(selected, hospitalById, now)} · bed{" "}
                {BED_CLASS_LABELS[selected.bedClass] ?? selected.bedClass} · ETA{" "}
                {selected.etaMin ?? "?"} min
              </p>
              <p className="meta">No vitals or photos are ever shown here.</p>
            </div>
          ) : null}

          {tab === "ambulances" ? (
            ambulances.length === 0 ? (
              <p className="meta">No active ambulances right now.</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Vehicle</th>
                    <th>ACK / Status</th>
                    <th>ETA</th>
                    <th>Last ping</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedAmbulances.map((ambulance) => (
                    <tr key={ambulance.id} onClick={() => setSelected(ambulance)} style={{ cursor: "pointer" }}>
                      <td className="table__strong">
                        {ambulance.vehicleReg}
                        {simOn && ambulance.vehicleReg !== "WB-01" ? (
                          <span className="badge badge--sim" style={{ marginLeft: 6 }}>
                            Simulated
                          </span>
                        ) : null}
                      </td>
                      <td>{formatAckSummary(ambulance, hospitalById, now)}</td>
                      <td>{ambulance.etaMin ?? "-"} min</td>
                      <td>
                        {ambulance.lastPing?.at
                          ? `${Math.max(0, Math.floor((now - new Date(ambulance.lastPing.at).getTime()) / 60_000))} min ago`
                          : "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : null}

          {tab === "beds" ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Hospital</th>
                  <th>Pool</th>
                  <th>Cap / Occ / Lock</th>
                  <th>Free</th>
                  <th>Soft-held</th>
                  <th>Freshness</th>
                  <th>Use</th>
                </tr>
              </thead>
              <tbody>
                {hospitals.flatMap((hospital) =>
                  Object.values(hospital.pools ?? {}).map((pool) => {
                    const used = pool.capacity > 0 ? Math.round(((pool.occupied + pool.locked) / pool.capacity) * 100) : 0;
                    return (
                      <tr key={`${hospital.id}-${pool.bedClass}`}>
                        <td className="table__strong">{hospital.name}</td>
                        <td>{BED_CLASS_LABELS[pool.bedClass] ?? pool.bedClass}</td>
                        <td>
                          {pool.capacity} / {pool.occupied} / {pool.locked}
                        </td>
                        <td>{pool.vacant}</td>
                        <td>{softHeldFor(hospital.id, pool.bedClass)}</td>
                        <td>
                          {pool.freshness} ({pool.ageMin ?? "?"}m by {pool.verifiedBy ?? "-"})
                        </td>
                        <td>
                          <span
                            style={{
                              display: "inline-block",
                              width: 72,
                              height: 8,
                              borderRadius: 999,
                              background: "#e8e8ed",
                              overflow: "hidden",
                              verticalAlign: "middle",
                            }}
                          >
                            <span
                              style={{
                                display: "block",
                                width: `${Math.min(100, used)}%`,
                                height: "100%",
                                background: used > 85 ? "#d70015" : "#0066cc",
                              }}
                            />
                          </span>{" "}
                          {used}%
                        </td>
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
          ) : null}

          {tab === "alerts" ? (
            alerts.length === 0 ? (
              <p className="meta">No alerts. Stale counts, silent ambulances and expiring locks appear here.</p>
            ) : (
              <div className="stack">
                {alerts.map((alert) => (
                  <AlertRow
                    key={alert.id}
                    tone={alert.severity === "bad" ? "bad" : "warn"}
                    label={alert.type}
                  >
                    {alertText(alert)}
                  </AlertRow>
                ))}
              </div>
            )
          ) : null}
        </section>
      </div>

      <section className="card stack" aria-label="Audit trail">
        <div className="row row--between" style={{ flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "var(--fs-headline)", fontWeight: 600 }}>Audit trail</h2>
          <div className="row">
            <BigButton variant="primary" onClick={verifyChain}>
              Verify Chain
            </BigButton>
            <BigButton onClick={anchorNow}>Anchor Now</BigButton>
          </div>
        </div>
        {verifyResult ? (
          <Banner tone={verifyResult.ok ? "ok" : "bad"} icon={verifyResult.ok ? "check" : "warn"}>
            {verifyResult.ok
              ? `Chain intact · ${verifyResult.seq ?? "?"} events`
              : `Chain broken at seq ${verifyResult.brokenSeq ?? "?"}`}
            {verifyResult.anchor
              ? ` · last anchored seq ${verifyResult.anchor.seq} at ${new Date(verifyResult.anchor.timestamp).toLocaleTimeString()}`
              : ""}
          </Banner>
        ) : null}
        {audit?.events?.length ? (
          <div style={{ overflowX: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Seq</th>
                  <th>Time</th>
                  <th>Type</th>
                  <th>Reason</th>
                  <th>Request</th>
                  <th>Hospital</th>
                  <th>Hash</th>
                </tr>
              </thead>
              <tbody>
                {[...audit.events].slice(-50).map((event) => (
                  <tr key={event.seq}>
                    <td>{event.seq}</td>
                    <td>{new Date(event.timestamp).toLocaleTimeString()}</td>
                    <td>{event.type}</td>
                    <td>{event.reasonCode}</td>
                    <td>{event.requestId ?? "-"}</td>
                    <td>{event.hospitalId ?? "-"}</td>
                    <td style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}>
                      {String(event.hash ?? "").slice(0, 12)}...
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="meta">No audit events yet.</p>
        )}
        <p className="meta">
          Honest limit: anchors.log lives on this server. Real tamper-evidence needs the head hash
          published where admins cannot edit it (daily email or a public Git commit).
        </p>
      </section>
    </main>
  );
}
