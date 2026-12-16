import { config as defaultConfig } from "../config.js";
import { DomainError } from "../domain/errors.js";
import { presentAlert, presentHospitalBrief, presentPool, presentRequest } from "../http/presenters.js";
import { adminOverviewView, hospitalView } from "../http/views.js";
import { deriveAlerts } from "../services/alerts.js";

/**
 * Socket.io layer (AGENT.md §12).
 *
 * One authenticated connection per client:
 *   - HOSPITAL joins `hospital:<id>` (never another hospital's room)
 *   - ADMIN joins `admin`
 *   - AMBULANCE joins `request:<id>` for its own active request only
 *
 * The store notifies this module after every committed transaction. Audit
 * events become live events with the audit `seq`; plain GPS pings have no audit
 * event, so they use the changed-request list and become `ambulance:moved`.
 * Every payload goes through the same presenters as REST, which is what keeps
 * vitals and photos out of admin payloads.
 */

const iso = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : null);
const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

function socketToken(socket) {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === "string" && authToken.trim() !== "") {
    return authToken.trim();
  }
  const queryToken = socket.handshake.query?.token;
  if (typeof queryToken === "string" && queryToken.trim() !== "") {
    return queryToken.trim();
  }
  const header = socket.handshake.headers?.authorization;
  if (typeof header === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match) return match[1].trim();
  }
  return null;
}

export function createRealtime({
  io,
  store,
  tokens,
  credentials,
  config = defaultConfig,
  clock = Date.now,
  timers = { setTimeout, clearTimeout },
  now = Date.now,
} = {}) {
  if (!io || typeof io.on !== "function") {
    throw new Error("createRealtime needs a Socket.io server");
  }
  if (!store || typeof store.subscribe !== "function") {
    throw new Error("createRealtime needs a store with subscribe()");
  }

  /** vehicleReg -> Set<socket>; lets a new request find its ambulance. */
  const ambulanceSockets = new Map();
  /** socket.id -> expiry timer handle. */
  const expiryTimers = new Map();

  const initialNow = clock();
  let lastAlertIds = new Set(
    deriveAlerts({
      hospitals: store.hospitals(),
      requests: store.requests(),
      now: initialNow,
      config,
    }).map((alert) => alert.id),
  );

  function authenticate(socket) {
    const token = socketToken(socket);
    if (!token) {
      throw new DomainError("UNAUTHORIZED", "A socket token is required");
    }
    if (token.startsWith("v1.")) {
      const auth = tokens.verifyAmbulanceToken(token);
      if (!credentials?.allowsVehicle?.(auth.vehicleReg)) {
        throw new DomainError(
          "UNAUTHORIZED",
          "This ambulance registration is not on the issued list",
        );
      }
      return { auth, token };
    }
    return { auth: tokens.verifySessionToken(token), token };
  }

  io.use((socket, next) => {
    try {
      const { auth, token } = authenticate(socket);
      socket.data.auth = auth;
      socket.data.token = token;
      next();
    } catch (error) {
      const code = error?.code === "AUTH_EXPIRED" ? "AUTH_EXPIRED" : "UNAUTHORIZED";
      const failure = new Error(code);
      failure.data = { code };
      next(failure);
    }
  });

  function snapshotFor(socket) {
    const auth = socket.data.auth;
    const timestamp = clock();

    if (auth.role === "AMBULANCE") {
      const request = store.activeRequestFor(auth.vehicleReg);
      return {
        role: "AMBULANCE",
        request: request
          ? presentRequest(request, {
              role: "AMBULANCE",
              now: timestamp,
              pass: tokens.passForRequest(request),
            })
          : null,
        hospitals: store.hospitals().map(presentHospitalBrief),
        seq: store.seq,
        serverTime: iso(timestamp),
      };
    }

    if (auth.role === "HOSPITAL") {
      return hospitalView(store, auth.hospitalId, timestamp, config);
    }

    return adminOverviewView(store, timestamp, config);
  }

  function joinRooms(socket) {
    const auth = socket.data.auth;

    if (auth.role === "HOSPITAL") {
      socket.join(`hospital:${auth.hospitalId}`);
      return;
    }

    if (auth.role === "ADMIN") {
      socket.join("admin");
      return;
    }

    const request = store.activeRequestFor(auth.vehicleReg);
    if (request) socket.join(`request:${request.id}`);

    let sockets = ambulanceSockets.get(auth.vehicleReg);
    if (!sockets) {
      sockets = new Set();
      ambulanceSockets.set(auth.vehicleReg, sockets);
    }
    sockets.add(socket);
  }

  function scheduleExpiry(socket) {
    const expiresAt = tokens.sessionExpiresAt?.(socket.data.token);
    if (!Number.isFinite(expiresAt)) return;

    const expire = () => {
      if (!socket.connected) return;
      socket.emit("auth:expired", {
        seq: store.seq,
        at: iso(now()),
      });
      socket.disconnect(true);
    };

    const delay = expiresAt - now();
    if (delay <= 0) {
      expire();
      return;
    }
    const handle = timers.setTimeout(expire, delay);
    expiryTimers.set(socket.id, handle);
    socket.data.expiryTimer = handle;
  }

  function emitAudit(event) {
    io.to("admin").emit("audit:appended", {
      seq: event.seq,
      serverTime: iso(clock()),
      event: { ...event, timestamp: iso(event.timestamp) },
    });
  }

  function emitRequestUpdate(request, seq, { moved = false } = {}) {
    const timestamp = clock();
    const base = { seq, serverTime: iso(timestamp) };

    io.to(`request:${request.id}`).emit("request:updated", {
      ...base,
      request: presentRequest(request, {
        role: "AMBULANCE",
        now: timestamp,
        pass: tokens.passForRequest(request),
      }),
    });

    const hospitalIds = new Set();
    if (request.acceptedHospitalId) hospitalIds.add(request.acceptedHospitalId);
    for (const offer of request.offers) {
      if (offer.status === "PENDING") hospitalIds.add(offer.hospitalId);
    }
    for (const hospitalId of hospitalIds) {
      io.to(`hospital:${hospitalId}`).emit("request:updated", {
        ...base,
        request: presentRequest(request, {
          role: "HOSPITAL",
          hospitalId,
          now: timestamp,
        }),
      });
    }

    io.to("admin").emit("request:updated", {
      ...base,
      request: presentRequest(request, { role: "ADMIN", now: timestamp }),
    });

    if (moved) {
      const movement = {
        ...base,
        requestId: request.id,
        vehicleReg: request.vehicleReg,
        state: request.state,
        acceptedHospitalId: request.acceptedHospitalId ?? null,
        etaMin: round1(request.etaMin),
        lastPing: request.lastPing
          ? {
              lat: request.lastPing.lat,
              lng: request.lastPing.lng,
              at: iso(request.lastPing.ts),
            }
          : null,
        anomalyFlag: Boolean(request.anomalyFlag),
      };
      io.to(`request:${request.id}`).emit("ambulance:moved", movement);
      io.to("admin").emit("ambulance:moved", movement);
    }
  }

  function emitOfferNew(request, hospitalId, seq) {
    const timestamp = clock();
    io.to(`hospital:${hospitalId}`).emit("offer:new", {
      seq,
      serverTime: iso(timestamp),
      request: presentRequest(request, {
        role: "HOSPITAL",
        hospitalId,
        now: timestamp,
      }),
    });
  }

  function emitOfferCancelled(request, hospitalId, seq) {
    io.to(`hospital:${hospitalId}`).emit("offer:cancelled", {
      seq,
      serverTime: iso(clock()),
      requestId: request.id,
      hospitalId,
    });
  }

  function emitPoolUpdate({ hospitalId, bedClass }, seq) {
    const timestamp = clock();
    const pool = store.pool(hospitalId, bedClass);
    if (!pool) return;
    const payload = {
      seq,
      serverTime: iso(timestamp),
      hospitalId,
      bedClass,
      pool: presentPool(pool, timestamp),
    };
    io.to(`hospital:${hospitalId}`).emit("pool:updated", payload);
    io.to("admin").emit("pool:updated", payload);
  }

  function emitWatchdogPrompt(event, request, seq) {
    const timestamp = clock();
    const reason = event.reasonCode === "SILENT_PROMPT" ? "SILENT" : "DIVERT";
    const hospitalId = request.acceptedHospitalId;
    const base = {
      seq,
      serverTime: iso(timestamp),
      requestId: request.id,
      hospitalId,
      reason,
    };

    if (hospitalId) {
      io.to(`hospital:${hospitalId}`).emit("watchdog:prompt", {
        ...base,
        request: presentRequest(request, {
          role: "HOSPITAL",
          hospitalId,
          now: timestamp,
        }),
      });
    }
    io.to(`request:${request.id}`).emit("watchdog:prompt", {
      ...base,
      request: presentRequest(request, {
        role: "AMBULANCE",
        now: timestamp,
        pass: tokens.passForRequest(request),
      }),
    });
    io.to("admin").emit("watchdog:prompt", {
      ...base,
      request: presentRequest(request, { role: "ADMIN", now: timestamp }),
    });
  }

  io.on("connection", (socket) => {
    joinRooms(socket);
    socket.emit("state:snapshot", snapshotFor(socket));
    scheduleExpiry(socket);

    socket.on("resync", (payload = {}) => {
      const sinceSeq = Number(payload?.sinceSeq);
      if (!Number.isFinite(sinceSeq) || sinceSeq !== store.seq) {
        socket.emit("state:snapshot", snapshotFor(socket));
        return;
      }
      socket.emit("state:in-sync", {
        seq: store.seq,
        serverTime: iso(clock()),
      });
    });

    socket.on("disconnect", () => {
      const handle = expiryTimers.get(socket.id);
      if (handle !== undefined) {
        timers.clearTimeout?.(handle);
        expiryTimers.delete(socket.id);
      }

      const auth = socket.data.auth;
      if (auth?.role === "AMBULANCE") {
        const sockets = ambulanceSockets.get(auth.vehicleReg);
        if (sockets) {
          sockets.delete(socket);
          if (sockets.size === 0) ambulanceSockets.delete(auth.vehicleReg);
        }
      }
    });
  });

  const unsubscribe = store.subscribe((change) => {
    const { seq, events, requestIds, pools, notes = [] } = change;
    const requestsWithAudit = new Set();

    for (const event of events) {
      emitAudit(event);

      const request = event.requestId ? store.request(event.requestId) : null;
      if (!request) continue;

      if (event.type === "OFFER") {
        if (event.reasonCode === "OFFER_SENT" && event.hospitalId) {
          emitOfferNew(request, event.hospitalId, seq);
        } else if (
          (event.reasonCode === "OFFER_REJECTED" ||
            event.reasonCode === "OFFER_EXPIRED" ||
            event.reasonCode === "OFFER_CANCELLED") &&
          event.hospitalId
        ) {
          emitOfferCancelled(request, event.hospitalId, seq);
        } else if (event.reasonCode === "OFFER_ACCEPTED") {
          // The first accept withdraws every other pending offer. Those
          // hospitals learn only that the offer is gone, not what happened.
          for (const offer of request.offers) {
            if (offer.status === "CANCELLED" && offer.hospitalId !== event.hospitalId) {
              emitOfferCancelled(request, offer.hospitalId, seq);
            }
          }
        }
        requestsWithAudit.add(request.id);
      } else if (event.type === "WATCHDOG") {
        if (
          event.reasonCode === "SILENT_PROMPT" ||
          event.reasonCode === "DIVERT_PROMPT"
        ) {
          emitWatchdogPrompt(event, request, seq);
        }
        requestsWithAudit.add(request.id);
      } else if (event.type === "ER_FULL") {
        // The sister hospital is the only pending offer after a handoff.
        for (const offer of request.offers) {
          if (offer.status === "PENDING") emitOfferNew(request, offer.hospitalId, seq);
        }
        requestsWithAudit.add(request.id);
      } else if (event.type === "REQUEST" || event.type === "GATE") {
        requestsWithAudit.add(request.id);
      }
    }

    // An ambulance can connect before its request exists, so it joins the room
    // as soon as the request is created.
    for (const requestId of requestIds) {
      const request = store.request(requestId);
      if (!request) continue;
      const sockets = ambulanceSockets.get(request.vehicleReg);
      if (sockets) {
        for (const socket of sockets) socket.join(`request:${request.id}`);
      }
    }

    const emitted = new Set();
    for (const requestId of requestsWithAudit) {
      const request = store.request(requestId);
      if (!request) continue;
      emitRequestUpdate(request, seq);
      emitted.add(requestId);
    }
    for (const requestId of requestIds) {
      if (emitted.has(requestId)) continue;
      const request = store.request(requestId);
      if (!request) continue;
      // No audit event means no state transition; only an actual GPS ping is
      // reported as movement. A photo upload also has no audit event, but it is
      // not a position update.
      emitRequestUpdate(request, seq, { moved: notes.includes("PING") });
    }

    for (const pool of pools) emitPoolUpdate(pool, seq);

    const timestamp = clock();
    const snapshot = store.snapshot();
    const alerts = deriveAlerts({
      hospitals: snapshot.hospitals,
      requests: snapshot.requests,
      now: timestamp,
      config,
    });
    const newAlerts = alerts.filter((alert) => !lastAlertIds.has(alert.id));
    lastAlertIds = new Set(alerts.map((alert) => alert.id));
    for (const alert of newAlerts) {
      io.to("admin").emit("alert:new", {
        seq,
        serverTime: iso(timestamp),
        alert: presentAlert(alert),
      });
    }
  });

  function close() {
    unsubscribe?.();
    for (const handle of expiryTimers.values()) {
      timers.clearTimeout?.(handle);
    }
    expiryTimers.clear();
    ambulanceSockets.clear();
  }

  return { close, snapshotFor };
}
