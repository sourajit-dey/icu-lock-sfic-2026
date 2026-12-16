/**
 * Offline GPS queue. The ambulance page keeps this in localStorage so a tunnel
 * or a dead zone does not lose the pings that prove the driver is moving. A
 * ping is only removed after the server accepts it; a failed flush leaves the
 * rest of the queue intact and in order (AGENT.md §16.1).
 */

const KEY = "icu-lock:pings";
const MAX_ENTRIES = 60;

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function defaultStorage() {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Private mode / blocked storage.
  }
  return memoryStorage();
}

function read(storage) {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function write(storage, entries) {
  try {
    storage.setItem(KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    // A full quota must not stop the ambulance from trying again.
  }
}

function valid(entry) {
  return (
    entry &&
    typeof entry.requestId === "string" &&
    Number.isFinite(entry.lat) &&
    Number.isFinite(entry.lng) &&
    entry.lat >= -90 &&
    entry.lat <= 90 &&
    entry.lng >= -180 &&
    entry.lng <= 180 &&
    Number.isFinite(entry.ts)
  );
}

export function createPingQueue(storage = defaultStorage()) {
  let counter = 0;

  function all() {
    return read(storage).filter(valid);
  }

  function enqueue({ requestId, lat, lng, ts = Date.now() }) {
    const entry = { requestId, lat, lng, ts, seq: counter++ };
    if (!valid(entry)) return false;
    write(storage, [...read(storage), entry]);
    return true;
  }

  function remove(predicate) {
    write(
      storage,
      read(storage).filter((entry) => !predicate(entry)),
    );
  }

  function clear() {
    write(storage, []);
  }

  /**
   * Sends oldest first. `send` is the API call. The first failure stops the
   * run: the network is probably still down, and order matters for ETA.
   */
  async function flush(send, { dropOn = () => false } = {}) {
    const entries = all();
    let sent = 0;

    for (const entry of entries) {
      try {
        await send(entry);
        remove((candidate) => candidate.seq === entry.seq && candidate.requestId === entry.requestId);
        sent += 1;
      } catch (error) {
        if (dropOn(error)) {
          remove(
            (candidate) =>
              candidate.seq === entry.seq && candidate.requestId === entry.requestId,
          );
          continue;
        }
        return { sent, remaining: all().length, error };
      }
    }

    return { sent, remaining: 0, error: null };
  }

  return { all, enqueue, flush, clear, key: KEY };
}

export const pingQueue = createPingQueue();
