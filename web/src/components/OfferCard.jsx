import Banner from "./Banner.jsx";
import BigButton from "./BigButton.jsx";
import Countdown from "./Countdown.jsx";
import FreshnessBadge from "./FreshnessBadge.jsx";
import Icon from "./Icon.jsx";

const VITALS = [
  ["ageYears", "Age", (value) => value],
  ["sex", "Sex", (value) => ({ M: "Male", F: "Female", O: "Other" })[value] ?? value],
  ["spo2", "SpO2", (value) => `${value}%`],
  ["bp", "BP", (value) => value],
  ["pulse", "Pulse", (value) => value],
  ["gcs", "GCS", (value) => value],
  ["temperatureC", "Temp", (value) => `${value} °C`],
  ["chiefComplaint", "Complaint", (value) => value],
];

export function Vitals({ vitals }) {
  if (!vitals) return null;
  const entries = VITALS.map(([field, label, show]) => {
    const value = vitals[field];
    if (value === null || value === undefined || value === "") return null;
    return { field, label, value: show(value) };
  }).filter(Boolean);

  if (entries.length === 0) return null;

  return (
    <dl className="offer__vitals">
      {entries.map((entry) => (
        <div key={entry.field}>
          <dt>{entry.label}</dt>
          <dd>{entry.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * An incoming request at the hospital. Never hides the ETA or the age of the
 * count it is offering — those are the two facts that make the decision honest.
 */
export default function OfferCard({
  vehicleReg,
  bedClassLabel,
  capabilityLabel,
  etaMin,
  distanceKm,
  freeBeds,
  freshness = {},
  photoUrl,
  photoSlot,
  vitals,
  deadlineAt,
  now = Date.now(),
  onAccept,
  onReject,
  onErFull,
  busy = false,
}) {
  return (
    <article className="card">
      <div className="offer">
        <div className="offer__photo">
          {photoSlot ??
            (photoUrl ? (
              <img
                src={photoUrl}
                alt={`Slip photographed by ${vehicleReg}`}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            ) : (
              <Icon name="camera" size={22} />
            ))}
        </div>

        <div>
          <div className="row row--between" style={{ gap: "var(--s-xs)" }}>
            <h3 style={{ fontSize: "17px", fontWeight: 600, letterSpacing: "-0.01em" }}>
              {vehicleReg} · {bedClassLabel}
            </h3>
            {capabilityLabel ? (
              <span className="badge badge--neutral">{capabilityLabel}</span>
            ) : null}
          </div>

          {deadlineAt ? (
            <div style={{ marginTop: "var(--s-xxs)" }}>
              <Countdown endsAt={deadlineAt} now={now} label="Offer expires in" />
            </div>
          ) : null}

          <div className="offer__facts">
            <div>
              <div className="offer__fact-label">ETA</div>
              <div className="offer__fact-value">
                {Number.isFinite(etaMin) ? `${etaMin} min` : "—"}
              </div>
            </div>
            <div>
              <div className="offer__fact-label">Distance</div>
              <div className="offer__fact-value">
                {Number.isFinite(distanceKm) ? `${distanceKm} km` : "—"}
              </div>
            </div>
            <div>
              <div className="offer__fact-label">Pool</div>
              <div className="offer__fact-value">
                {Number.isFinite(freeBeds) ? `${freeBeds} free` : "—"}
              </div>
            </div>
          </div>

          <div style={{ marginTop: "var(--s-xs)" }}>
            <FreshnessBadge
              level={freshness.level}
              verifiedAt={freshness.verifiedAt}
              verifiedBy={freshness.verifiedBy}
              now={now}
            />
          </div>

          <Vitals vitals={vitals} />

          <Banner style={{ marginTop: "var(--s-sm)" }}>Unverified, check the slip photo.</Banner>

          <div className="offer__actions">
            <BigButton variant="primary" onClick={onAccept} disabled={busy}>
              Accept &amp; lock bed
            </BigButton>
            <BigButton onClick={onReject} disabled={busy}>
              Reject
            </BigButton>
            <BigButton variant="danger" onClick={onErFull} disabled={busy}>
              ER Full
            </BigButton>
          </div>
        </div>
      </div>
    </article>
  );
}
