import { randomUUID } from "node:crypto";

/**
 * Memory-only slip photo store (AGENT.md §15).
 *
 * The bytes never leave this process: no disk writes, no logs, no audit fields
 * and no JSON snapshots. A request holds only a random `photoRef`; the bytes
 * live here until they are replaced, the request ends, or the TTL passes.
 */

const ALLOWED_IMAGE_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const ALLOWED = new Set(ALLOWED_IMAGE_TYPES);

/**
 * Detects the image type from magic bytes rather than trusting the multipart
 * Content-Type header. Returns null for anything that is not a JPEG, PNG or
 * WebP, so a renamed text file cannot reach the OCR provider.
 */
export function sniffImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((byte, index) => buffer[index] === byte)) {
    return "image/png";
  }

  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

export function isAllowedImageMime(mimeType) {
  return ALLOWED.has(mimeType);
}

export function createPhotoStore({
  clock = Date.now,
  ttlMs = 60 * 60_000,
  timers = { setInterval, clearInterval },
} = {}) {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error("createPhotoStore needs a positive ttlMs");
  }

  /** photoRef -> { ref, requestId, buffer, mimeType, sizeBytes, createdAt, expiresAt } */
  const photos = new Map();
  let timer = null;

  function put({ requestId, buffer, mimeType }) {
    if (typeof requestId !== "string" || requestId === "") {
      throw new Error("A photo needs a requestId");
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error("A photo needs a non-empty buffer");
    }
    if (!isAllowedImageMime(mimeType)) {
      throw new Error(`Unsupported photo type "${mimeType}"`);
    }

    const now = clock();
    const ref = randomUUID();
    const photo = Object.freeze({
      ref,
      requestId,
      buffer,
      mimeType,
      sizeBytes: buffer.length,
      createdAt: now,
      expiresAt: now + ttlMs,
    });
    photos.set(ref, photo);
    return photo;
  }

  /** Returns the internal record (with bytes) or null. Lazy-expires on read. */
  function get(ref) {
    const photo = photos.get(ref);
    if (!photo) return null;
    if (photo.expiresAt <= clock()) {
      photos.delete(ref);
      return null;
    }
    return photo;
  }

  function remove(ref) {
    return photos.delete(ref);
  }

  function removeByRequest(requestId) {
    let removed = 0;
    for (const [ref, photo] of photos) {
      if (photo.requestId === requestId) {
        photos.delete(ref);
        removed += 1;
      }
    }
    return removed;
  }

  /** Drops every photo whose TTL has passed. Returns how many were removed. */
  function prune(now = clock()) {
    let removed = 0;
    for (const [ref, photo] of photos) {
      if (photo.expiresAt <= now) {
        photos.delete(ref);
        removed += 1;
      }
    }
    return removed;
  }

  function start({ intervalMs = 60_000 } = {}) {
    if (timer) return;
    timer = timers.setInterval(() => prune(), intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) timers.clearInterval?.(timer);
    timer = null;
  }

  return {
    put,
    get,
    remove,
    removeByRequest,
    prune,
    start,
    stop,
    get size() {
      return photos.size;
    },
  };
}
