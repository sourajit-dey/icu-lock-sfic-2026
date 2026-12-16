import { useEffect, useRef, useState } from "react";

/**
 * Countdowns are server truth. `serverTime` from every REST/socket payload is
 * used to correct the phone clock; the UI never invents a deadline.
 */
export function serverOffset(serverTime) {
  if (!serverTime) return 0;
  const parsed = new Date(serverTime).getTime();
  return Number.isFinite(parsed) ? parsed - Date.now() : 0;
}

export function useServerNow(serverTime) {
  const offset = useRef(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    offset.current = serverOffset(serverTime);
    setNow(Date.now() + offset.current);
  }, [serverTime]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + offset.current), 1000);
    return () => clearInterval(id);
  }, []);

  return now;
}

/** A one-second ticker for local UI clocks (session history, age labels). */
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
