import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Banner, BigButton, Icon } from "../components";

const KNOWN_PINS = {
  "HOSP-A": "Howrah District Hospital",
  "HOSP-B": "Kolkata Medical College ICU",
  "HOSP-C": "Park Circus Critical Care",
  "HOSP-D": "Uluberia Sub-Divisional Hospital",
  "HOSP-E": "Lake Gardens Sister ICU",
};

export default function HospitalLogin({ onLogin, busy, error, pins }) {
  const [params] = useSearchParams();
  const [hospitalId, setHospitalId] = useState(params.get("h") ?? "");
  const [pin, setPin] = useState("");
  const [showPins, setShowPins] = useState(false);

  function submit(event) {
    event.preventDefault();
    if (!hospitalId.trim() || !pin.trim() || busy) return;
    onLogin(hospitalId.trim(), pin);
  }

  function fillPin(id) {
    const pinValue = pins?.[id];
    if (!pinValue) return;
    setHospitalId(id);
    setPin(pinValue);
  }

  const normalizedId = hospitalId.trim();
  const matchingPin = pins?.[normalizedId] ?? null;
  const availableHospitals = pins
    ? Object.keys(pins).map((id) => [id, KNOWN_PINS[id] ?? id])
    : Object.entries(KNOWN_PINS);

  return (
    <main className="hosp-login">
      <form className="hosp-login__card card stack stack--lg" onSubmit={submit}>
        <div className="row" style={{ gap: "var(--s-xs)" }}>
          <span className="hosp-logo">
            <Icon name="lock" size={22} />
          </span>
          <div>
            <h1 className="card__title">Hospital console</h1>
            <p className="meta">ICU Lock · Seva First 2026</p>
          </div>
        </div>

        <Banner tone="proto">
          <strong>Prototype.</strong> Do not use this for a real emergency. Call 108.
        </Banner>

        {error ? (
          <Banner tone="bad" icon="warn">
            {error}
          </Banner>
        ) : null}

        <label className="field">
          <span className="field__label">Hospital ID</span>
          <input
            className="input"
            value={hospitalId}
            onChange={(event) => setHospitalId(event.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="e.g. h1"
            required
          />
        </label>

        <label className="field">
          <span className="field__label">PIN</span>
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

        {pins && availableHospitals.length > 0 ? (
          <div className="stack" style={{ gap: "var(--s-xs)" }}>
            <div className="row" style={{ gap: "var(--s-xs)", flexWrap: "wrap" }}>
              {matchingPin ? (
                <BigButton
                  type="button"
                  variant="secondary"
                  block
                  onClick={() => fillPin(normalizedId)}
                >
                  Autofill PIN for {normalizedId}
                </BigButton>
              ) : null}
              <BigButton
                type="button"
                variant="secondary"
                block
                onClick={() => setShowPins((open) => !open)}
              >
                {showPins ? "Hide hospital PINs" : "Autofill hospital PIN"}
              </BigButton>
            </div>
            {showPins ? (
              <div className="card stack" style={{ fontSize: "var(--fs-fine)", gap: "var(--s-xs)" }}>
                <p style={{ margin: 0, fontWeight: 600 }}>Click a hospital to autofill ID and PIN</p>
                {availableHospitals.map(([id, name]) => (
                  <button
                    key={id}
                    type="button"
                    className="row"
                    style={{
                      width: "100%",
                      textAlign: "left",
                      border: "1px solid var(--hairline-soft)",
                      padding: "var(--s-xs) var(--s-sm)",
                      background: "var(--pearl)",
                      borderRadius: "var(--r-control)",
                      cursor: "pointer",
                    }}
                    onClick={() => fillPin(id)}
                  >
                    <span className="meta" style={{ flex: 1 }}>
                      <strong style={{ color: "var(--ink)" }}>{id}</strong> — {name}
                    </span>
                    <code className="num" style={{ fontFamily: "inherit" }}>{pins[id] ?? "—"}</code>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <BigButton
          as="button"
          type="submit"
          variant="primary"
          block
          icon="arrow"
          disabled={busy || !hospitalId.trim() || !pin.trim()}
        >
          {busy ? "Signing in..." : "Sign in"}
        </BigButton>

        <p className="meta">
          Use the hospital ID and PIN issued by the control room. This console
          sees only your hospital&apos;s offers and beds.
        </p>
      </form>
    </main>
  );
}
