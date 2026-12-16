import Icon from "./Icon.jsx";
import { cx } from "./cx.js";

const LEVELS = {
  FRESH: { className: "fresh--ok", icon: "check" },
  AGING: { className: "fresh--warn", icon: "hourglass" },
  STALE: { className: "fresh--bad", icon: "warn" },
};

function ageLabel(ageMs) {
  const minutes = Math.max(0, Math.floor(ageMs / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * A count is only as good as its age. Shown anywhere a bed number appears.
 * `verifiedAt` and `verifiedBy` come from the server; lock and gate-scan
 * never reset them — only a human touch does (AGENT.md §6).
 */
export default function FreshnessBadge({
  level = "FRESH",
  verifiedAt,
  verifiedBy,
  now = Date.now(),
  className,
}) {
  const spec = LEVELS[level] ?? LEVELS.FRESH;
  const age = verifiedAt ? ageLabel(now - new Date(verifiedAt).getTime()) : null;
  const who = verifiedBy === "NURSE" ? "Nurse" : verifiedBy === "NODAL" ? "Nodal" : null;

  let text;
  if (!age) text = "Not verified yet";
  else if (level === "STALE") text = `Count last verified ${age} ago`;
  else text = `Verified ${age} ago${who ? ` by ${who}` : ""}`;

  return (
    <span className={cx("fresh", spec.className, className)}>
      <Icon name={spec.icon} size={14} />
      {text}
    </span>
  );
}
