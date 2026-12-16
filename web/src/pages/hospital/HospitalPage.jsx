import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Banner, BedPoolCard, BigButton, Icon, OfferCard } from "../../components";
import ActiveRequestCard from "../../hospital/ActiveRequestCard.jsx";
import AuthorizedPhoto from "../../hospital/AuthorizedPhoto.jsx";
import HospitalLogin from "../../hospital/HospitalLogin.jsx";
import { applyHospitalEvent } from "../../hospital/reducer.js";
import {
  acceptOffer,
  adjustPool,
  api,
  erFull,
  getHealth,
  getHospitalState,
  keepLock,
  lockRequest,
  loginHospital,
  rejectOffer,
  releaseLock,
  scanPass,
  setPool,
  simulateHospitalExpire,
  verifyPool,
} from "../../lib/api.js";
import { useServerNow } from "../../lib/clock.js";
import { useSocket } from "../../lib/useSocket.js";

const TOKEN_KEY = "icu-hospital-token";
const BED_CLASS_LABELS = {
  L3_VENT: "Level-3 Ventilator",
  L2_ICU: "ICU",
  SISTER_QUOTA: "Sister quota",
};
const CAPABILITY_LABELS = { NEURO_CT: "Neuro / CT", CARDIAC_CATH: "Cardiac / Cath Lab" };
const FINAL_STATES = new Set(["OCCUPIED", "EXPIRED", "CANCELLED", "DIVERTED", "REJECTED_ALL"]);

function storedSession() {
  try {
    const raw = sessionStorage.getItem(TOKEN_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export default function HospitalPage() {
  const [session, setSession] = useState(storedSession);
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [tab, setTab] = useState("offers");
  const [setCountsFor, setSetCountsFor] = useState(null);
  const [countsForm, setCountsForm] = useState({ capacity: "", occupied: "" });
  const [passText, setPassText] = useState("");
  const [scanResult, setScanResult] = useState(null);
  const [seen, setSeen] = useState({});
  const [pins, setPins] = useState(null);
  const [simOn, setSimOn] = useState(false);
  const offersSeededRef = useRef(false);
  const videoRef = useRef(null);
  const cameraTimerRef = useRef(null);

  const token = session?.token ?? null;
  const now = useServerNow(view?.serverTime);

  const loadState = useCallback(async () => {
    if (!token) return;
    const snapshot = await getHospitalState(token);
    setView(snapshot);
    setError(null);
  }, [token]);

  const ensureDemoOffers = useCallback(async () => {
    if (!token) return;
    try {
      await api("/sim/hospital-offers", { token, method: "POST", body: {} });
      await loadState();
    } catch {
      // ignore if SIMULATOR=false
    }
  }, [token, loadState]);

  const loadPins = useCallback(async () => {
    try {
      const res = await fetch("/api/pins");
      if (res.ok) {
        const data = await res.json();
        setPins(data.hospitalPins ?? {});
      }
    } catch {
      // ignore - dev endpoint only
    }
  }, []);

  useEffect(() => {
    loadPins();
    getHealth()
      .then((h) => setSimOn(Boolean(h?.simulator)))
      .catch(() => {});
  }, [loadPins]);

  useEffect(() => {
    if (!token) {
      offersSeededRef.current = false;
      return;
    }
    loadState()
      .then(() => {
        if (simOn && !offersSeededRef.current) {
          offersSeededRef.current = true;
          return ensureDemoOffers();
        }
        return undefined;
      })
      .catch((failure) => {
        if (failure?.code === "UNAUTHORIZED" || failure?.status === 401) {
          sessionStorage.removeItem(TOKEN_KEY);
          setSession(null);
        } else {
          setError(failure?.code ?? "NETWORK");
        }
      });
  }, [token, simOn, loadState, ensureDemoOffers]);

  const handlers = useMemo(
    () => ({
      "state:snapshot": (payload) => setView((current) => applyHospitalEvent(current, "state:snapshot", payload)),
      "offer:new": (payload) => setView((current) => applyHospitalEvent(current, "offer:new", payload)),
      "offer:cancelled": (payload) =>
        setView((current) => applyHospitalEvent(current, "offer:cancelled", payload)),
      "request:updated": (payload) => {
        if (payload?.request?.state === "EXPIRED") {
          setNotice({
            tone: "warn",
            text: `Lock expired for ${payload.request.vehicleReg ?? "ambulance"} - bed automatically unlocked and added back to available count.`,
          });
        }
        setView((current) => applyHospitalEvent(current, "request:updated", payload));
      },
      "watchdog:prompt": (payload) =>
        setView((current) => applyHospitalEvent(current, "watchdog:prompt", payload)),
      "pool:updated": (payload) =>
        setView((current) => applyHospitalEvent(current, "pool:updated", payload)),
      "alert:new": (payload) => setView((current) => applyHospitalEvent(current, "alert:new", payload)),
      "auth:expired": () => {
        loadState().catch(() => {
          sessionStorage.removeItem(TOKEN_KEY);
          setSession(null);
        });
      },
    }),
    [loadState],
  );

  useSocket({ token, handlers, enabled: Boolean(token) });

  // Remember every request this console has seen, for the History tab.
  useEffect(() => {
    if (!view) return;
    setSeen((current) => {
      const next = { ...current };
      for (const request of [...(view.offers ?? []), ...(view.active ?? [])]) {
        next[request.id] = request;
      }
      return next;
    });
  }, [view]);

  useEffect(() => () => {
    if (cameraTimerRef.current) clearInterval(cameraTimerRef.current);
    videoRef.current?.srcObject?.getTracks?.().forEach((track) => track.stop());
  }, []);

  async function run(action, successMessage = null) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await loadState();
      if (successMessage) {
        setNotice({ tone: "ok", text: successMessage });
      }
    } catch (failure) {
      setNotice(null);
      setError(failure?.code ?? "NETWORK");
    } finally {
      setBusy(false);
    }
  }

  async function onLogin(hospitalId, pin) {
    setBusy(true);
    setError(null);
    try {
      const result = await loginHospital(hospitalId, pin);
      const next = { token: result.token, hospitalId: result.hospitalId };
      sessionStorage.setItem(TOKEN_KEY, JSON.stringify(next));
      setSession(next);
    } catch (failure) {
      setError(failure?.code === "UNAUTHORIZED" ? "Wrong hospital ID or PIN" : (failure?.code ?? "NETWORK"));
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    sessionStorage.removeItem(TOKEN_KEY);
    setSession(null);
    setView(null);
  }

  async function doScan(pass) {
    setScanResult(null);
    setError(null);
    try {
      const outcome = await scanPass(token, pass);
      setScanResult({ ok: true, text: `Admitted ${outcome.request?.vehicleReg ?? ""} - bed occupied.` });
      setPassText("");
      await loadState();
    } catch (failure) {
      setScanResult({ ok: false, text: failure?.code ?? "Scan failed" });
    }
  }

  async function startCameraScan() {
    const Detector = window.BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia || !videoRef.current) {
      setScanResult({ ok: false, text: "Camera barcode scanning is not available here - paste the pass token instead." });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      const detector = new Detector();
      cameraTimerRef.current = setInterval(async () => {
        try {
          const codes = await detector.detect(videoRef.current);
          if (codes?.[0]?.rawValue) {
            clearInterval(cameraTimerRef.current);
            cameraTimerRef.current = null;
            stream.getTracks().forEach((track) => track.stop());
            doScan(codes[0].rawValue);
          }
        } catch {
          /* keep trying until the presenter pastes instead */
        }
      }, 400);
    } catch {
      setScanResult({ ok: false, text: "Camera unavailable - paste the pass token instead." });
    }
  }

  if (!session) {
    return <HospitalLogin onLogin={onLogin} busy={busy} error={error} pins={pins} />;
  }

  const hospital = view?.hospital ?? null;
  const offers = view?.offers ?? [];
  const active = view?.active ?? [];
  const pools = hospital ? Object.values(hospital.pools ?? {}) : [];
  const needsVerify = pools.some((pool) => pool.freshness === "AGING" || pool.freshness === "STALE");
  const history = Object.values(seen).filter(
    (request) =>
      FINAL_STATES.has(request.state) ||
      (!offers.some((o) => o.id === request.id) && !active.some((a) => a.id === request.id)),
  );

  const promptFor = (request) => {
    const alert = (view?.alerts ?? []).find(
      (entry) => entry.requestId === request.id && /SILENT|DIVERT/.test(entry.type ?? ""),
    );
    if (!alert) return null;
    return alert.type.includes("DIVERT") ? "DIVERT" : "SILENT";
  };

  return (
    <main className="hosp-shell">
      <header className="hosp-head">
        <div>
          <h1 className="hosp-head__title">
            {hospital?.name ?? session.hospitalId}
          </h1>
          <p className="meta">Nodal Officer console · ICU Lock</p>
        </div>
        <div className="row" style={{ gap: "var(--s-xs)" }}>
          {simOn ? (
            <BigButton onClick={ensureDemoOffers} disabled={busy}>
              Refresh offers
            </BigButton>
          ) : null}
          <BigButton onClick={logout} disabled={busy}>
            Sign out
          </BigButton>
        </div>
      </header>

      <Banner tone="proto">
        <strong>Prototype: simulated hospitals.</strong> Do not use this for a real emergency. Call 108.
      </Banner>

      {pools.length > 0 ? (
        <section className="hosp-summary" aria-label="Live bed availability">
          {pools.map((pool) => {
            const label = BED_CLASS_LABELS[pool.bedClass] ?? pool.bedClass;
            const tone =
              pool.freshness === "STALE" ? "bad" : pool.freshness === "AGING" ? "warn" : "ok";
            const freshnessText =
              pool.freshness === "STALE" ? "Stale" : pool.freshness === "AGING" ? "Aging" : "Fresh";
            return (
              <div className="hosp-summary__card" key={pool.bedClass}>
                <div className="hosp-summary__info">
                  <span className="hosp-summary__name">{label}</span>
                  <div className="hosp-summary__counts">
                    <span className="hosp-summary__vacant">
                      {pool.vacant} / {pool.capacity} free
                    </span>
                    <span className="hosp-summary__detail">
                      {pool.locked} locked · {pool.occupied} occupied
                    </span>
                  </div>
                </div>
                <div className="hosp-summary__actions">
                  <span className={`badge badge--${tone}`}>
                    <Icon
                      name={pool.freshness === "STALE" ? "warn" : pool.freshness === "AGING" ? "hourglass" : "check"}
                      size={12}
                    />
                    {freshnessText}
                  </span>
                  <button
                    type="button"
                    className="btn btn--secondary hosp-summary__verify"
                    disabled={busy}
                    onClick={() =>
                      run(() => verifyPool(token, pool.bedClass), `Verified ${label} bed count.`)
                    }
                  >
                    Verify
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      ) : null}

      {needsVerify ? (
        <Banner tone="warn" icon="hourglass">
          Verify your bed counts - a pool is aging or stale.
        </Banner>
      ) : null}

      {notice ? (
        <Banner tone={notice.tone ?? "ok"} icon={notice.tone === "warn" ? "warn" : "check"}>
          {notice.text}
        </Banner>
      ) : null}

      {error ? (
        <Banner tone="bad" icon="warn">
          {error}
        </Banner>
      ) : null}

      <nav className="tabs" role="tablist" aria-label="Hospital console sections">
        {[
          ["offers", `Offers (${offers.length})`],
          ["beds", "Beds"],
          ["gate", "Gate Scan"],
          ["history", `History (${history.length})`],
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

      {tab === "offers" ? (
        <section className="stack stack--lg" aria-label="Incoming offers and accepted requests">
          {active.length ? (
            <>
              <h2 className="hosp-section-title">Accepted / locked</h2>
              <div className="hosp-cards-grid">
                {active.map((request) => (
                  <ActiveRequestCard
                    key={request.id}
                    request={request}
                    hospital={hospital}
                    token={token}
                    now={now}
                    prompt={promptFor(request)}
                    busy={busy}
                    onLock={() =>
                      run(
                        () => lockRequest(token, request.id),
                        `Locked bed for ${request.vehicleReg}. Available bed count updated.`,
                      )
                    }
                    onKeep={() =>
                      run(
                        () => keepLock(token, request.id),
                        `Lock confirmed for ${request.vehicleReg}.`,
                      )
                    }
                    onRelease={() =>
                      run(
                        () => releaseLock(token, request.id),
                        `Released lock for ${request.vehicleReg}. Bed count restored.`,
                      )
                    }
                    onSimulateExpiry={
                      simOn
                        ? () =>
                            run(
                              () => simulateHospitalExpire(token, request.id),
                              `No-show timer set to 5s for ${request.vehicleReg} - bed will auto-unlock at 00:00.`,
                            )
                        : null
                    }
                    onErFull={() =>
                      run(() => erFull(token, request.id, hospital?.sisterHospitalId))
                    }
                  />
                ))}
              </div>
            </>
          ) : null}

          <h2 className="hosp-section-title">
            Incoming offers ({offers.length})
          </h2>
          {offers.length === 0 ? (
            <p className="meta">No offers right now. New ambulance requests appear here live.</p>
          ) : (
            <div className="hosp-cards-grid">
              {offers.map((request) => {
                const ownOffer = (request.offers ?? []).find((o) => o.hospitalId === hospital?.id);
                const pool = hospital?.pools?.[request.bedClass];
                return (
                  <OfferCard
                    key={request.id}
                    vehicleReg={request.vehicleReg}
                    bedClassLabel={BED_CLASS_LABELS[request.bedClass] ?? request.bedClass}
                    capabilityLabel={request.capability ? CAPABILITY_LABELS[request.capability] : null}
                    etaMin={request.etaMin}
                    freeBeds={pool?.vacant}
                    freshness={{
                      level: pool?.freshness,
                      verifiedAt: pool?.verifiedAt,
                      verifiedBy: pool?.verifiedBy,
                    }}
                    photoSlot={
                      request.photoRef ? (
                        <AuthorizedPhoto token={token} requestId={request.id} photoRef={request.photoRef} />
                      ) : null
                    }
                    vitals={request.unverifiedVitals}
                    deadlineAt={ownOffer?.deadlineAt}
                    now={now}
                    busy={busy}
                    onAccept={() =>
                      run(
                        () => acceptOffer(token, request.id),
                        `Accepted offer for ${request.vehicleReg}. Available bed count updated.`,
                      )
                    }
                    onReject={() => run(() => rejectOffer(token, request.id))}
                    onErFull={() => run(() => erFull(token, request.id, hospital?.sisterHospitalId))}
                  />
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {tab === "beds" ? (
        <section className="stack stack--lg" aria-label="Bed counts">
          <p className="meta">
            You are the source of truth for these counts. Ambulance locks auto-decrement free beds and
            auto-unlock on timeout; use <strong>Walk-in (-1)</strong> for offline emergency patients,{" "}
            <strong>+1 Free</strong> on discharge/unlock, or <strong>Verify</strong> to confirm counts.
          </p>
          <div className="pools-grid">
            {pools.map((pool) => {
              const label = BED_CLASS_LABELS[pool.bedClass] ?? pool.bedClass;
              return (
                <div className="stack" key={pool.bedClass}>
                  <BedPoolCard
                    name={label}
                    vacant={pool.vacant}
                    capacity={pool.capacity}
                    occupied={pool.occupied}
                    locked={pool.locked}
                    level={pool.freshness}
                    verifiedAt={pool.verifiedAt}
                    verifiedBy={pool.verifiedBy}
                    now={now}
                    busy={busy}
                    onVerify={() =>
                      run(
                        () => verifyPool(token, pool.bedClass),
                        `Verified ${label} bed count (${pool.vacant} free).`,
                      )
                    }
                    onAdjustFree={() =>
                      run(() => adjustPool(token, pool.bedClass, 1), `Freed 1 bed in ${label}.`)
                    }
                    onAdjustTaken={() =>
                      run(
                        () => adjustPool(token, pool.bedClass, -1),
                        `Walk-in emergency took 1 bed in ${label}.`,
                      )
                    }
                    onSetCounts={() => {
                      setSetCountsFor(pool.bedClass);
                      setCountsForm({
                        capacity: String(pool.capacity),
                        occupied: String(pool.occupied),
                      });
                    }}
                  />
                  {setCountsFor === pool.bedClass ? (
                    <form
                      className="card stack"
                      onSubmit={(event) => {
                        event.preventDefault();
                        run(
                          () =>
                            setPool(
                              token,
                              pool.bedClass,
                              Number(countsForm.capacity),
                              Number(countsForm.occupied),
                            ),
                          `Updated counts for ${label}.`,
                        ).then(() => setSetCountsFor(null));
                      }}
                    >
                      <div className="hosp-set-counts__row">
                        <label className="field">
                          <span className="field__label">Capacity</span>
                          <input
                            className="input"
                            type="number"
                            min="0"
                            required
                            value={countsForm.capacity}
                            onChange={(event) => setCountsForm((f) => ({ ...f, capacity: event.target.value }))}
                          />
                        </label>
                        <label className="field">
                          <span className="field__label">Occupied ({pool.locked} locked)</span>
                          <input
                            className="input"
                            type="number"
                            min="0"
                            required
                            value={countsForm.occupied}
                            onChange={(event) => setCountsForm((f) => ({ ...f, occupied: event.target.value }))}
                          />
                        </label>
                      </div>
                      <div className="row">
                        <BigButton type="submit" variant="primary" disabled={busy}>
                          Save counts
                        </BigButton>
                        <BigButton onClick={() => setSetCountsFor(null)} disabled={busy}>
                          Cancel
                        </BigButton>
                      </div>
                    </form>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === "gate" ? (
        <section className="stack stack--lg" aria-label="Gate scan">
          <p className="meta">
            Scan the ambulance pass QR with the camera, or paste the pass token. A pass works once, at
            its own hospital, before expiry.
          </p>
          <video ref={videoRef} playsInline muted style={{ width: "100%", maxHeight: 280, borderRadius: 18, background: "#272729" }} />
          <div className="row">
            <BigButton variant="primary" onClick={startCameraScan} disabled={busy}>
              <Icon name="camera" size={18} /> Use camera
            </BigButton>
          </div>
          <label className="field">
            <span className="field__label">Pass token</span>
            <textarea
              className="input"
              rows={3}
              value={passText}
              onChange={(event) => setPassText(event.target.value)}
              placeholder="Paste the signed pass token"
            />
          </label>
          <div className="row">
            <BigButton
              variant="primary"
              disabled={busy || !passText.trim()}
              onClick={() => doScan(passText.trim())}
            >
              Scan pass
            </BigButton>
          </div>
          {scanResult ? (
            <Banner tone={scanResult.ok ? "ok" : "bad"} icon={scanResult.ok ? "check" : "warn"}>
              {scanResult.text}
            </Banner>
          ) : null}
        </section>
      ) : null}

      {tab === "history" ? (
        <section className="stack" aria-label="Request history this session">
          {history.length === 0 ? (
            <p className="meta">Nothing finished yet this session. Completed requests land here.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Vehicle</th>
                  <th>Bed</th>
                  <th>State</th>
                  <th>Hospital</th>
                </tr>
              </thead>
              <tbody>
                {history.map((request) => (
                  <tr key={request.id}>
                    <td className="table__strong">{request.vehicleReg}</td>
                    <td>{BED_CLASS_LABELS[request.bedClass] ?? request.bedClass}</td>
                    <td>{request.state}</td>
                    <td>{request.acceptedHospitalId ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
    </main>
  );
}
