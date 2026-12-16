import Icon from "./Icon.jsx";
import { cx } from "./cx.js";

const TONE_CLASS = {
  ok: "badge--ok",
  warn: "badge--warn",
  bad: "badge--bad",
  info: "badge--info",
  sim: "badge--sim",
  neutral: "badge--neutral",
};

const DEFAULT_ICON = {
  ok: "check",
  warn: "hourglass",
  bad: "warn",
  info: "info",
  sim: "dot",
  neutral: "dot",
};

/**
 * Every status in the product is icon + text. Never text alone,
 * never colour alone — DESIGN.md §6.
 */
export default function StatusBadge({
  tone = "neutral",
  icon,
  size = "md",
  className,
  children,
  ...rest
}) {
  return (
    <span className={cx("badge", TONE_CLASS[tone], size === "lg" && "badge--lg", className)} {...rest}>
      <Icon name={icon ?? DEFAULT_ICON[tone]} size={size === "lg" ? 16 : 14} />
      {children}
    </span>
  );
}
