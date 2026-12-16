import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes, useNavigate, useParams } from "react-router-dom";

import AmbulanceApp from "./ambulance/AmbulanceApp.jsx";
import { Banner, BigButton, Icon } from "./components";
import { enterAmbulance, getHealth, simulateAmbulanceReset } from "./lib/api.js";
import { I18nProvider } from "./lib/i18n.jsx";
import AdminPage from "./pages/admin/AdminPage.jsx";
import AmbulanceEnterPage from "./pages/ambulance/AmbulanceEnterPage.jsx";
import HospitalPage from "./pages/hospital/HospitalPage.jsx";
import "./styles/tokens.css";
import "./styles/components.css";
import "./styles/pages.css";

/**
 * One React app on one port (AGENT.md §3): the ambulance driver page at
 * /a/<token> (or /ambulance in demo mode), the hospital console at /hospital,
 * and Swasthya Bhawan oversight at /admin.
 */

function AmbulanceRoute() {
  const { token } = useParams();
  return <AmbulanceApp token={token} />;
}

function HomePage() {
  const navigate = useNavigate();
  const [simOn, setSimOn] = useState(false);
  const [ambBusy, setAmbBusy] = useState(false);
  const [ambError, setAmbError] = useState(null);

  useEffect(() => {
    getHealth()
      .then((h) => setSimOn(Boolean(h?.simulator)))
      .catch(() => {});
  }, []);

  async function launchDemoAmbulance() {
    if (ambBusy) return;
    setAmbBusy(true);
    setAmbError(null);
    try {
      const res = await enterAmbulance("WB-01");
      await simulateAmbulanceReset(res.token).catch(() => {});
      const query = res.replayRouteId ? `?replay=${encodeURIComponent(res.replayRouteId)}` : "";
      navigate(`/a/${encodeURIComponent(res.token)}${query}`);
    } catch {
      setAmbError("Could not launch WB-01. Open Manual Entry or run npm run reset.");
    } finally {
      setAmbBusy(false);
    }
  }

  return (
    <div className="home-shell">
      <header className="home-nav">
        <div className="home-nav__inner">
          <span className="home-brand">
            <Icon name="lock" size={18} />
            <span>ICU Lock</span>
          </span>
          <span className="badge badge--sim">Simulated · Seva First 2026</span>
        </div>
      </header>

      <main className="home-main">
        <div className="home-head">
          <h1 className="home-title">Pre-Arrival ICU Bed-Locking</h1>
          <p className="home-sub">
            Select a portal below to simulate an ambulance referral, manage beds at the hospital console, or monitor the NH-16 corridor.
          </p>
        </div>

        <Banner tone="proto">
          <strong>Prototype: simulated hospitals.</strong> Do not use for a real emergency. Call 108.
        </Banner>

        {ambError ? (
          <Banner tone="bad" icon="warn">
            {ambError}
          </Banner>
        ) : null}

        <section className="home-grid" aria-label="Operational portals">
          <article className="home-card">
            <div className="home-card__head">
              <span className="home-card__icon">
                <Icon name="nav" size={20} />
              </span>
              <h2 className="home-card__title">Ambulance portal</h2>
              <p className="home-card__body">
                Create an ICU request from a laptop without a QR scanner, replay route GPS, and view the signed arrival pass.
              </p>
            </div>
            <div className="home-card__actions">
              {simOn ? (
                <>
                  <BigButton
                    variant="primary"
                    block
                    icon="arrow"
                    disabled={ambBusy}
                    onClick={launchDemoAmbulance}
                  >
                    {ambBusy ? "Opening WB-01..." : "Simulate WB-01 Request"}
                  </BigButton>
                  <BigButton as={Link} to="/ambulance" variant="secondary" block>
                    Enter any Ambulance ID
                  </BigButton>
                </>
              ) : (
                <p className="meta">Scan the QR sticker inside the vehicle to open the ambulance screen.</p>
              )}
            </div>
          </article>

          <article className="home-card">
            <div className="home-card__head">
              <span className="home-card__icon">
                <Icon name="bed" size={20} />
              </span>
              <h2 className="home-card__title">Hospital console</h2>
              <p className="home-card__body">
                Review incoming offers, lock beds, update counts, and scan ambulance passes at the gate.
              </p>
            </div>
            <div className="home-card__actions">
              <BigButton as={Link} to="/hospital" variant="primary" block icon="arrow">
                Open Hospital Console
              </BigButton>
            </div>
          </article>

          <article className="home-card">
            <div className="home-card__head">
              <span className="home-card__icon">
                <Icon name="pin" size={20} />
              </span>
              <h2 className="home-card__title">Swasthya Bhawan admin</h2>
              <p className="home-card__body">
                Watch live ambulances and beds across the corridor map, check alerts, and verify the audit log.
              </p>
            </div>
            <div className="home-card__actions">
              <BigButton as={Link} to="/admin" variant="secondary" block icon="arrow">
                Open Admin Map
              </BigButton>
            </div>
          </article>
        </section>
      </main>
    </div>
  );
}

const rootElement = document.getElementById("root");
createRoot(rootElement).render(
  <StrictMode>
    <I18nProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/ambulance" element={<AmbulanceEnterPage />} />
          <Route path="/a/:token" element={<AmbulanceRoute />} />
          <Route path="/hospital" element={<HospitalPage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="*" element={<HomePage />} />
        </Routes>
      </BrowserRouter>
    </I18nProvider>
  </StrictMode>,
);

// Service worker caches static files only, never /api or sockets (§16.1).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
