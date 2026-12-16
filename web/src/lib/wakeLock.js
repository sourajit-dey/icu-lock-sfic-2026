import { useEffect, useRef, useState } from "react";

/**
 * Keeps the ambulance screen awake while a request is live. Chrome releases
 * the lock when the tab is hidden, so it is re-requested on visibility. A
 * phone that does not support it still works; the UI just does not claim it.
 */
export function useWakeLock(enabled) {
  const sentinel = useRef(null);
  const [supported, setSupported] = useState(false);
  const [active, setActive] = useState(false);

  useEffect(() => {
    setSupported(typeof navigator !== "undefined" && "wakeLock" in navigator);
  }, []);

  useEffect(() => {
    if (!enabled || !supported) {
      setActive(false);
      return undefined;
    }

    let cancelled = false;

    async function acquire() {
      if (document.visibilityState !== "visible") return;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (cancelled) {
          await lock.release();
          return;
        }
        sentinel.current = lock;
        setActive(true);
        lock.addEventListener("release", () => {
          if (!cancelled) setActive(false);
        });
      } catch {
        if (!cancelled) setActive(false);
      }
    }

    function onVisibility() {
      if (document.visibilityState === "visible") acquire();
    }

    acquire();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      const lock = sentinel.current;
      sentinel.current = null;
      if (lock) lock.release().catch(() => undefined);
      setActive(false);
    };
  }, [enabled, supported]);

  return { supported, active };
}
