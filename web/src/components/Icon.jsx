/**
 * Icon — the only icon set in the product.
 * Inline SVG so there is no webfont request and no extra dependency.
 * Stroke inherits currentColor, so a status badge colours its own icon.
 */
const PATHS = {
  check: <path d="M20 6 9 17l-5-5" />,
  hourglass: (
    <>
      <path d="M6 3h12M6 21h12" />
      <path d="M7 3c0 4.5 3.2 6.4 5 7.5C10.2 11.6 7 13.5 7 18M17 3c0 4.5-3.2 6.4-5 7.5 1.8 1.1 5 3 5 7.5" />
    </>
  ),
  warn: (
    <>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4M12 17h.01" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.6h.01" />
    </>
  ),
  dot: <circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none" />,
  lock: (
    <>
      <rect x="4" y="10" width="16" height="11" rx="2.5" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </>
  ),
  signal: (
    <>
      <path d="M3 3l18 18" />
      <path d="M8.5 16.5a5 5 0 0 1 7 0" />
      <path d="M5 13a10 10 0 0 1 4-2.3" />
      <path d="M19 13a10 10 0 0 0-3.2-2.1" />
      <path d="M2 9a15 15 0 0 1 5-3" />
      <path d="M22 9a15 15 0 0 0-9-3.8" />
    </>
  ),
  camera: (
    <>
      <path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  vent: <path d="M3 12h3.5l2-6 3 12 2.5-9 1.7 3H21" />,
  bed: (
    <>
      <path d="M3 19v-9a2 2 0 0 1 2-2h8a5 5 0 0 1 5 5v1" />
      <path d="M3 15h18M3 19h18" />
      <circle cx="7.5" cy="12" r="1.6" />
    </>
  ),
  brain: (
    <>
      <path d="M9.5 3.5a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 1.5 5.2A3 3 0 0 0 9.5 20a2.5 2.5 0 0 0 2.5-2.5v-12A2 2 0 0 0 9.5 3.5Z" />
      <path d="M14.5 3.5a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-1.5 5.2A3 3 0 0 1 14.5 20 2.5 2.5 0 0 1 12 17.5" />
    </>
  ),
  heart: (
    <path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 1 0-7.1 7.1L12 21l8.8-8.3a5 5 0 0 0 0-7.1Z" />
  ),
  pin: (
    <>
      <path d="M12 21s7-6.6 7-11a7 7 0 1 0-14 0c0 4.4 7 11 7 11Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  nav: <path d="M3.5 11 21 3l-8 17.5-2.4-7.1L3.5 11Z" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  shield: (
    <>
      <path d="M12 3 20 6v5.5c0 4.6-3.3 7.9-8 9.5-4.7-1.6-8-4.9-8-9.5V6l8-3Z" />
      <path d="m8.5 12 2.4 2.4 4.6-4.8" />
    </>
  ),
};

export default function Icon({ name = "info", size = 16, className, ...rest }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {PATHS[name] ?? PATHS.info}
    </svg>
  );
}
