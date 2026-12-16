import { cx } from "./cx.js";

function format(totalSeconds) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function spoken(totalSeconds) {
  if (totalSeconds === 0) return "expired";
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return m > 0 ? `${m} min ${s} s left` : `${s} s left`;
}

/**
 * Server-driven countdown.
 *
 * `endsAt` must come from the server (lock expiry), and `now` from the shared
 * clock in `lib/clock.js`, which is corrected for server offset. Never invent
 * a deadline on the client.
 */
export default function Countdown({
  endsAt,
  now = Date.now(),
  label,
  size,
  warnAt = 30_000,
  className,
}) {
  const ms = Math.max(0, new Date(endsAt).getTime() - now);
  const total = Math.ceil(ms / 1000);
  const tone = total === 0 ? "bad" : ms <= warnAt ? "warn" : null;

  return (
    <span
      className={cx(
        "countdown",
        size === "xl" && "countdown--xl",
        tone && `countdown--${tone}`,
        className,
      )}
    >
      <span className="countdown__time num" aria-hidden="true">
        {format(total)}
      </span>
      {label ? <span className="countdown__label">{label}</span> : null}
      <span className="sr-only">{spoken(total)}</span>
    </span>
  );
}
