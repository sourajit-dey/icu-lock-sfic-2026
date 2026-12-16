import { Banner, BigButton, Countdown, StatusBadge } from "../components";
import { Vitals } from "../components/OfferCard";
import { haversineKm } from "../lib/format";
import AuthorizedPhoto from "./AuthorizedPhoto";

const PROMPTS = {
  SILENT: "The ambulance has gone quiet. Keep the lock or release it.",
  DIVERT: "The ambulance is moving away. Keep the lock or release it.",
};

export default function ActiveRequestCard({
  request,
  hospital,
  token,
  now,
  prompt,
  busy,
  onLock,
  onKeep,
  onRelease,
  onErFull,
  onSimulateExpiry,
}) {
  const locked = request.state === "LOCKED";
  const distance =
    Number.isFinite(request.lastPing?.lat) && Number.isFinite(hospital?.coordinates?.lat)
      ? (() => {
          const toRad = (value) => (value * Math.PI) / 180;
          const dLat = toRad(hospital.coordinates.lat - request.lastPing.lat);
          const dLng = toRad(hospital.coordinates.lng - request.lastPing.lng);
          const a =
            Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(request.lastPing.lat)) *
              Math.cos(toRad(hospital.coordinates.lat)) *
              Math.sin(dLng / 2) ** 2;
          return Math.round(2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a))) * 10) / 10;
        })()
      : null;

  return (
    <article className="card stack">
      <div className="row row--between">
        <div>
          <h3 style={{ fontSize: "17px", fontWeight: 600, letterSpacing: "-0.01em" }}>
            {request.vehicleReg}
          </h3>
          <p className="meta">
            {request.bedClass === "L3_VENT"
              ? "Ventilator ICU"
              : request.bedClass === "L2_ICU"
                ? "ICU bed"
                : "Sister quota"}
            {request.capability ? ` · ${request.capability === "NEURO_CT" ? "Neuro / CT" : "Cardiac cath"}` : ""}
          </p>
        </div>
        <StatusBadge tone={locked ? "ok" : "info"} icon={locked ? "lock" : "hourglass"}>
          {locked ? "Locked" : "Agreed"}
        </StatusBadge>
      </div>

      {locked ? (
        <Countdown endsAt={request.lockExpiresAt} now={now} label="Lock expires in" />
      ) : (
        <Banner tone="info" icon="info">
          The bed locks when the ambulance is close.
        </Banner>
      )}

      {prompt ? (
        <Banner tone="warn" icon="hourglass">
          {PROMPTS[prompt] ?? PROMPTS.SILENT}
        </Banner>
      ) : null}

      {request.keepLockConfirmed && locked ? (
        <StatusBadge tone="ok" icon="check">
          Lock confirmed
        </StatusBadge>
      ) : null}

      <div className="active-request">
        <div className="active-request__photo">
          {request.photoRef ? (
            <AuthorizedPhoto
              token={token}
              requestId={request.id}
              photoRef={request.photoRef}
              alt={`Slip from ${request.vehicleReg}`}
            />
          ) : (
            <span className="meta">No slip photo</span>
          )}
        </div>

        <div className="stack">
          <div className="offer__facts">
            <div>
              <div className="offer__fact-label">ETA</div>
              <div className="offer__fact-value">
                {Number.isFinite(request.etaMin) ? `${request.etaMin} min` : "—"}
              </div>
            </div>
            <div>
              <div className="offer__fact-label">Distance</div>
              <div className="offer__fact-value">
                {Number.isFinite(distance) ? `${distance} km` : "—"}
              </div>
            </div>
            <div>
              <div className="offer__fact-label">Lock epoch</div>
              <div className="offer__fact-value">{request.lockEpoch ?? 0}</div>
            </div>
          </div>
          <Vitals vitals={request.unverifiedVitals} />
        </div>
      </div>

      <div className="offer__actions">
        {!locked && onLock ? (
          <BigButton variant="primary" icon="lock" onClick={onLock} disabled={busy}>
            Lock bed
          </BigButton>
        ) : null}
        {locked ? (
          <BigButton variant="primary" onClick={onKeep} disabled={busy}>
            Keep lock
          </BigButton>
        ) : null}
        {locked ? (
          <BigButton variant="danger" onClick={onRelease} disabled={busy}>
            Release
          </BigButton>
        ) : null}
        {locked && onSimulateExpiry ? (
          <BigButton onClick={onSimulateExpiry} disabled={busy}>
            Simulate timeout (5s)
          </BigButton>
        ) : null}
        <BigButton variant="danger" onClick={onErFull} disabled={busy}>
          ER Full
        </BigButton>
      </div>
    </article>
  );
}
