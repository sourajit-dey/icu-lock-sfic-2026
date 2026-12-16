import Icon from "./Icon.jsx";
import { cx } from "./cx.js";

const TONES = {
  ok: { badge: "badge--ok", icon: "check" },
  warn: { badge: "badge--warn", icon: "hourglass" },
  bad: { badge: "badge--bad", icon: "warn" },
  info: { badge: "badge--info", icon: "info" },
  sim: { badge: "badge--sim", icon: "dot" },
};

/**
 * A derived alert (AGENT.md §12.3). Newest first, one sentence, no free text.
 */
export default function AlertRow({ tone = "warn", icon, label, children, age, className }) {
  const spec = TONES[tone] ?? TONES.warn;
  return (
    <div className={cx("alert", className)}>
      <span className={cx("badge", spec.badge)}>
        <Icon name={icon ?? spec.icon} size={14} />
        {label}
      </span>
      <span className="alert__text">{children}</span>
      {age ? <span className="alert__age">{age}</span> : null}
    </div>
  );
}
