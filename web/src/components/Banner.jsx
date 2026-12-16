import Icon from "./Icon.jsx";
import { cx } from "./cx.js";

const TONES = {
  info: { className: null, icon: "info" },
  sim: { className: "banner--sim", icon: "dot" },
  proto: { className: "banner--proto", icon: "shield" },
  bad: { className: "banner--bad", icon: "warn" },
  warn: { className: "banner--warn", icon: "hourglass" },
};

/**
 * Fixed messages only — no free text. Each one maps to a rule in AGENT.md:
 * Unverified (7), Simulated (2), Prototype (2), No bed confirmed (16.1).
 */
export default function Banner({ tone = "info", icon, className, children, style }) {
  const spec = TONES[tone] ?? TONES.info;
  return (
    <div className={cx("banner", spec.className, className)} role="note" style={style}>
      <Icon name={icon ?? spec.icon} size={18} />
      <div>{children}</div>
    </div>
  );
}
