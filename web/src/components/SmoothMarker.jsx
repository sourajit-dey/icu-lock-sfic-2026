import { useEffect, useRef } from "react";
import { Marker } from "react-leaflet";

/**
 * Smoothly glides a Leaflet marker between coordinate updates using
 * requestAnimationFrame (like Google Maps navigation), avoiding CSS transform
 * conflicts during map pan/zoom and respecting prefers-reduced-motion.
 */
export default function SmoothMarker({
  position,
  durationMs = 2100,
  icon,
  eventHandlers,
  children,
}) {
  const markerRef = useRef(null);
  const currentRef = useRef(position);
  const animRef = useRef(null);
  const lat = position?.[0];
  const lng = position?.[1];

  useEffect(() => {
    const marker = markerRef.current;
    if (!marker || !Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;

    const to = [lat, lng];
    const from = currentRef.current ?? to;
    if (from[0] === to[0] && from[1] === to[1]) {
      marker.setLatLng(to);
      return undefined;
    }

    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduce || durationMs <= 0) {
      currentRef.current = to;
      marker.setLatLng(to);
      return undefined;
    }

    if (animRef.current) cancelAnimationFrame(animRef.current);
    const start = performance.now();

    const step = (now) => {
      const t = Math.min(1, (now - start) / durationMs);
      const nextLat = from[0] + (to[0] - from[0]) * t;
      const nextLng = from[1] + (to[1] - from[1]) * t;
      currentRef.current = [nextLat, nextLng];
      marker.setLatLng(currentRef.current);
      if (t < 1) {
        animRef.current = requestAnimationFrame(step);
      } else {
        animRef.current = null;
      }
    };

    animRef.current = requestAnimationFrame(step);
    return () => {
      if (animRef.current) {
        cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
    };
  }, [lat, lng, durationMs]);

  return (
    <Marker
      ref={markerRef}
      position={currentRef.current}
      icon={icon}
      eventHandlers={eventHandlers}
    >
      {children}
    </Marker>
  );
}
