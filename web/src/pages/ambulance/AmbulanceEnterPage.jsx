import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Banner, BigButton, Icon } from "../../components";
import { enterAmbulance, getHealth, getRegisteredAmbulances } from "../../lib/api.js";

/**
 * Manual ambulance entry (/ambulance), enabled only when SIMULATOR=true.
 * When SIMULATOR=false this screen renders 404 just like the backend route,
 * keeping production restricted to real QR sticker URLs (/a/<token>).
 */
export default function AmbulanceEnterPage() {
  const navigate = useNavigate();
  const [allowed, setAllowed] = useState(null);
  const [vehicles, setVehicles] = useState([]);
  const [ambulanceId, setAmbulanceId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const health = await getHealth();
        if (!alive) return;
        const simOn = Boolean(health?.simulator);
        setAllowed(simOn);
        if (simOn) {
          const list = await getRegisteredAmbulances().catch(() => null);
          if (alive && Array.isArray(list?.vehicles)) setVehicles(list.vehicles);
        }
      } catch {
        if (alive) setAllowed(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function onSubmit(event) {
    event.preventDefault();
    const clean = ambulanceId.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await enterAmbulance(clean);
      const query = res.replayRouteId ? `?replay=${encodeURIComponent(res.replayRouteId)}` : "";
      navigate(`/a/${encodeURIComponent(res.token)}${query}`);
    } catch (failure) {
      if (failure?.code === "UNKNOWN_AMBULANCE" || failure?.status === 404) {
        setError("Unknown ambulance ID. Check the registered IDs listed below.");
      } else if (failure?.code === "RATE_LIMITED" || failure?.status === 429) {
        setError("Too many attempts. Please wait a minute before trying again.");
      } else {
        setError("Unable to open ambulance screen. Please check the server connection.");
      }
    } finally {
      setBusy(false);
    }
  }

  if (allowed === null) {
    return (
      <main className="amb-shell">
        <div className="amb-boot" role="status">
          <span className="amb-boot__spinner" aria-hidden="true" />
          <span className="meta">Loading...</span>
        </div>
      </main>
    );
  }

  if (allowed === false) {
    return (
      <main className="amb-shell">
        <div className="amb-centered stack stack--lg">
          <span className="amb-empty__icon amb-empty__icon--bad">
            <Icon name="warn" size={40} />
          </span>
          <h1 className="amb-title">404 — Not found</h1>
          <p className="amb-lede">
            Manual ambulance entry is disabled in this mode. Scan the vehicle QR sticker.
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="hosp-login">
      <form className="hosp-login__card card stack stack--lg" onSubmit={onSubmit}>
        <div className="row" style={{ gap: "var(--s-xs)" }}>
          <span className="hosp-logo">
            <Icon name="lock" size={22} />
          </span>
          <div>
            <h1 className="card__title">Ambulance entry</h1>
            <p className="meta">ICU Lock · Demo vehicle lookup</p>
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
          <span className="field__label">Ambulance ID</span>
          <input
            className="input"
            value={ambulanceId}
            onChange={(event) => setAmbulanceId(event.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="e.g. WB-01"
            required
          />
          {vehicles.length > 0 ? (
            <span className="meta">Valid seeded IDs: {vehicles.join(", ")}</span>
          ) : null}
        </label>

        <BigButton
          as="button"
          type="submit"
          variant="primary"
          size="lg"
          block
          icon="arrow"
          disabled={busy || !ambulanceId.trim()}
        >
          {busy ? "Opening..." : "Enter"}
        </BigButton>
      </form>
    </main>
  );
}
