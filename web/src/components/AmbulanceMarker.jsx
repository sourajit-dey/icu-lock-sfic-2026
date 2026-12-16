import Icon from "./Icon.jsx";
import { cx } from "./cx.js";

const TONE_CLASS = {
  active: "marker--active",
  warn: "marker--warn",
  sim: "marker--sim",
  silent: "marker--silent",
  hospital: "marker--hospital",
};

/**
 * Map marker. Hue is reserved for status: a simulated ambulance uses a dashed
 * ring, not a different colour. Position is the only inline style allowed,
 * because it is data from the map.
 */
export default function AmbulanceMarker({ label, tone = "active", icon, x, y, title, ...rest }) {
  return (
    <span
      className={cx("marker", TONE_CLASS[tone])}
      style={x != null && y != null ? { left: `${x}%`, top: `${y}%`, position: "absolute", transform: "translate(-50%, -50%)" } : undefined}
      title={title}
      {...rest}
    >
      {icon ? <Icon name={icon} size={16} /> : null}
      {label}
    </span>
  );
}
