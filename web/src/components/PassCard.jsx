import Countdown from "./Countdown.jsx";
import StatusBadge from "./StatusBadge.jsx";
import BigButton from "./BigButton.jsx";

/**
 * The pass. Rendered only when the request is LOCKED — every other state says
 * "no bed confirmed". Dark tile on purpose: it must never look like the paper
 * slip, and it must read in daylight at arm's length.
 */
export default function PassCard({
  hospitalName,
  code,
  epoch = 0,
  etaMin,
  distanceKm,
  endsAt,
  now,
  qrSrc,
  mapSlot,
  onNavigate,
  onCall,
  labels = {},
  etaText,
}) {
  const text = {
    bedHeldAt: "Bed held at",
    locked: "Locked",
    expires: "Pass expires in",
    epoch: "EPOCH",
    show: "Show this QR at the gate",
    navigate: "Navigate",
    call: "Call 108",
    eta: "ETA",
    etaUnknown: "Waiting for GPS",
    ...labels,
  };
  const fallbackEta =
    Number.isFinite(etaMin) && Number.isFinite(distanceKm)
      ? `${text.eta} ${etaMin} min · ${distanceKm} km`
      : text.etaUnknown;

  return (
    <article className="pass">
      <div className="pass__head">
        <div>
          <div className="meta">{text.bedHeldAt}</div>
          <h2 className="pass__hospital">{hospitalName}</h2>
        </div>
        <StatusBadge tone="ok" icon="lock">
          {text.locked}
        </StatusBadge>
      </div>

      <Countdown endsAt={endsAt} now={now} label={text.expires} size="xl" />

      <div className="pass__body">
        <div className="pass__qr-wrap">
          <div className="pass__qr">
            {qrSrc ? <img src={qrSrc} alt="Pass QR code" /> : null}
          </div>
          <p className="meta" style={{ margin: 0 }}>
            {text.show}
          </p>
          <div className="pass__code">
            {code} · {text.epoch} {epoch}
          </div>
        </div>
        {mapSlot ? <div className="pass__map">{mapSlot}</div> : null}
      </div>

      <div className="row row--between">
        <span className="meta">{etaText ?? fallbackEta}</span>
      </div>

      <div className="row" style={{ gap: "var(--s-xs)" }}>
        <BigButton variant="primary" size="lg" icon="nav" className="grow" onClick={onNavigate}>
          {text.navigate}
        </BigButton>
        {onCall ? (
          <BigButton size="lg" onClick={onCall}>
            {text.call}
          </BigButton>
        ) : null}
      </div>
    </article>
  );
}
