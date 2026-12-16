import Icon from "./Icon.jsx";
import { cx } from "./cx.js";

function Age({ level, verifiedAt, verifiedBy, now }) {
  if (!verifiedAt) return null;
  const minutes = Math.max(0, Math.floor((now - new Date(verifiedAt).getTime()) / 60_000));
  const age = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
  const who = verifiedBy === "NURSE" ? "Nurse" : "Nodal";
  const icon = level === "STALE" ? "warn" : level === "AGING" ? "hourglass" : "check";
  return (
    <span className={cx("fresh", level === "STALE" ? "fresh--bad" : level === "AGING" ? "fresh--warn" : "fresh--ok")}>
      <Icon name={icon} size={14} />
      {level === "STALE" ? `Count last verified ${age} ago` : `Verified ${age} ago by ${who}`}
    </span>
  );
}

/**
 * The nodal officer's unit of ownership. `vacant` is always passed in from the
 * server — it is derived (capacity − occupied − locked) and never computed in UI.
 */
export default function BedPoolCard({
  name,
  vacant,
  capacity,
  occupied,
  locked,
  level = "FRESH",
  verifiedAt,
  verifiedBy,
  now = Date.now(),
  busy = false,
  onVerify,
  onAdjustFree,
  onAdjustTaken,
  onSetCounts,
}) {
  const tone = level === "STALE" ? "bad" : level === "AGING" ? "warn" : "ok";
  const label = level === "STALE" ? "Stale" : level === "AGING" ? "Aging" : "Fresh";
  const icon = level === "STALE" ? "warn" : level === "AGING" ? "hourglass" : "check";

  return (
    <section className="card pool-card">
      <div className="pool">
        <div className="pool__top">
          <div>
            <h3 className="pool__name">{name}</h3>
            <p className="pool__vacant">
              <span className="pool__count num">{vacant}</span>
              <span className="pool__unit">
                {vacant === 1 ? "bed free" : "beds free"}
                <span className="pool__cap num"> / {capacity}</span>
              </span>
            </p>
          </div>
          <span className={cx("badge", `badge--${tone}`)}>
            <Icon name={icon} size={14} />
            {label}
          </span>
        </div>

        <div className="pool__stats">
          <div className="pool__stat">
            <div className="pool__stat-label">Capacity</div>
            <div className="pool__stat-value num">{capacity}</div>
          </div>
          <div className="pool__stat">
            <div className="pool__stat-label">Occupied</div>
            <div className="pool__stat-value num">{occupied}</div>
          </div>
          <div className="pool__stat">
            <div className="pool__stat-label">Locked</div>
            <div className="pool__stat-value num">{locked}</div>
          </div>
        </div>

        <Age level={level} verifiedAt={verifiedAt} verifiedBy={verifiedBy} now={now} />

        <div className="pool__actions">
          <button className="btn btn--secondary" type="button" onClick={onVerify} disabled={busy}>
            <Icon name="check" size={14} /> Verify
          </button>
          <button
            className="btn btn--quiet"
            type="button"
            onClick={onAdjustFree}
            disabled={busy || occupied <= 0}
            title="Free 1 occupied bed (+1 Free)"
          >
            +1 Free
          </button>
          <button
            className="btn btn--quiet"
            type="button"
            onClick={onAdjustTaken}
            disabled={busy || vacant <= 0}
            title="Offline walk-in emergency patient takes 1 free bed"
          >
            Walk-in (−1)
          </button>
          <button className="btn btn--quiet" type="button" onClick={onSetCounts} disabled={busy}>
            Set counts
          </button>
        </div>
      </div>
    </section>
  );
}
