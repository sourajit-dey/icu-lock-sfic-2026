import { cx } from "./cx.js";

const STATE_CLASS = {
  done: "tl__item--done",
  now: "tl__item--now",
  bad: "tl__item--bad",
};

/** One state change in a request's life. No vitals, no photo (AGENT.md §14). */
export default function TimelineItem({ state, label, time, children }) {
  return (
    <div className={cx("tl__item", STATE_CLASS[state])}>
      <span className="tl__dot" />
      <span className="tl__label">
        {label}
        {children}
      </span>
      <span className="tl__time">{time ?? "—"}</span>
    </div>
  );
}
