import { randomUUID } from "node:crypto";

import { etaTo } from "../domain/eta.js";
import {
  STATE,
  acceptOffer,
  cancel,
  createRequest,
  recordPing,
} from "../domain/state.js";
import { offerTopCandidates, rankRequest } from "../services/offering.js";
import { pointAtDistance, routeLengthKm } from "./seed.js";

/**
 * Auto-starting background fleet (only active when `SIMULATOR=true`).
 *
 * Seeds 3 background ambulances as LOCKED at server boot and advances them
 * slowly along saved road routes in a loop using the real state machine and
 * `store.transact`, so live sockets (`ambulance:moved`, `pool:updated`) light
 * up `/admin` immediately with zero UI controls.
 */
export function createBackgroundFleet({
  store,
  config,
  clock = Date.now,
  story,
  routes = {},
}) {
  const members = (story?.cast ?? []).filter((m) => m.role === "background");
  const bgRegs = new Set(members.map((m) => m.reg));
  // reg -> { requestId, routeId, bedClass, destinationHospitalId, distKm, totalKm, lastTickMs }
  const fleet = new Map();
  const autoAcceptTimers = new Map();
  let unsubscribe = null;
  let timer = null;
  let running = false;

  async function autoAcceptRequest(requestId) {
    autoAcceptTimers.delete(requestId);
    if (!running) return;
    await store
      .transact((tx) => {
        const now = clock();
        const current = tx.request(requestId);
        if (!current || current.state !== STATE.OFFERED) return;
        const pendingOffer = (current.offers ?? []).find((o) => o.status === "PENDING");
        if (!pendingOffer) return;
        const targetHospital = tx.hospital(pendingOffer.hospitalId);
        if (!targetHospital) return;

        const estimate = etaTo(
          targetHospital,
          {
            lastPing: current.lastPing,
            smoothedSpeedKmh: current.smoothedSpeedKmh,
            validPings: current.validPings,
            anomalyFlag: current.anomalyFlag,
          },
          config,
        );
        const etaMin = estimate ? estimate.etaMin : current.etaMin;
        const accepted = acceptOffer(current, {
          hospitalId: targetHospital.id,
          etaMin,
          now,
          config,
          deferLock: true,
        });
        if (!accepted.changed) return;

        tx.saveRequest(accepted.request);
        tx.audit({
          type: "OFFER",
          reasonCode: "OFFER_ACCEPTED",
          requestId: current.id,
          hospitalId: targetHospital.id,
          fromState: STATE.OFFERED,
          toState: accepted.request.state,
          bedClass: current.bedClass,
        });
      })
      .catch(() => null);
  }

  function scheduleAutoAcceptCheck(requestIds = []) {
    if (!running || typeof store.subscribe !== "function") return;
    for (const reqId of requestIds) {
      const req = store.request(reqId);
      if (!req || bgRegs.has(req.vehicleReg)) continue;
      // Only auto-accept the hero manual ambulance (WB-01) so Hospital demo offers stay open for click testing.
      if (req.vehicleReg !== config.BACKGROUND_HERO_REG) continue;
      if (req.state === STATE.OFFERED && !autoAcceptTimers.has(reqId)) {
        const t = setTimeout(() => {
          void autoAcceptRequest(reqId);
        }, config.SIM_AUTO_ACCEPT_MS ?? 4000);
        t.unref?.();
        autoAcceptTimers.set(reqId, t);
      } else if (req.state !== STATE.OFFERED && autoAcceptTimers.has(reqId)) {
        clearTimeout(autoAcceptTimers.get(reqId));
        autoAcceptTimers.delete(reqId);
      }
    }
  }

  function pointsFor(routeId) {
    return routes[routeId]?.points ?? routes[routeId] ?? null;
  }

  async function ensureLockedMember(member) {
    const points = pointsFor(member.routeId);
    if (!points || points.length < 2) return null;
    const totalKm = routeLengthKm(points);
    const startGps = pointAtDistance(points, 0);

    const reqId = await store.transact((tx) => {
      const now = clock();
      const existing = tx.activeRequestFor(member.reg);
      if (existing) {
        return existing.id;
      }

      let req = createRequest({
        id: randomUUID(),
        vehicleReg: member.reg,
        bedClass: member.bedClass,
        capability: null,
        idempotencyKey: `bg-${member.reg}-${now}`,
        now,
      });
      req = recordPing(
        req,
        { lat: startGps.lat, lng: startGps.lng, ts: now },
        { hospital: null, now, config },
      ).request;

      const ranked = rankRequest({
        request: req,
        hospitals: tx.hospitals(),
        requests: tx.requests(),
        now,
        config,
      });
      // Ensure the scripted background target is offered so it locks the expected hub.
      const targetHospital = tx.hospital(member.destinationHospitalId);
      const offered = offerTopCandidates(req, ranked.candidates, now, config);
      let offerReq = offered.request;
      if (
        targetHospital &&
        !(offerReq.offers ?? []).some((o) => o.hospitalId === targetHospital.id)
      ) {
        offerReq = {
          ...offerReq,
          offers: [
            ...(offerReq.offers ?? []),
            {
              hospitalId: targetHospital.id,
              status: "PENDING",
              offeredAt: now,
              deadlineAt: now + config.ACK_SLA_SEC * 1000,
            },
          ],
        };
      }

      tx.saveRequest(offerReq);
      tx.audit({
        type: "REQUEST",
        reasonCode: "REQUEST_CREATED",
        requestId: offerReq.id,
        fromState: STATE.CREATED,
        toState: offerReq.state,
        bedClass: offerReq.bedClass,
      });

      if (targetHospital) {
        const estimate = etaTo(
          targetHospital,
          {
            lastPing: offerReq.lastPing,
            smoothedSpeedKmh: offerReq.smoothedSpeedKmh,
            validPings: offerReq.validPings,
            anomalyFlag: offerReq.anomalyFlag,
          },
          config,
        );
        const etaMin = estimate ? estimate.etaMin : offerReq.etaMin;
        const accepted = acceptOffer(offerReq, {
          hospitalId: targetHospital.id,
          etaMin,
          now,
          config,
        });
        if (accepted.changed) {
          if (accepted.effects?.length) {
            tx.applyEffects(accepted.effects);
          }
          tx.saveRequest(accepted.request);
          tx.audit({
            type: "REQUEST",
            reasonCode:
              accepted.request.state === STATE.LOCKED ? "LOCK" : "OFFER_ACCEPTED",
            requestId: accepted.request.id,
            hospitalId: targetHospital.id,
            fromState: offerReq.state,
            toState: accepted.request.state,
            bedClass: accepted.request.bedClass,
          });
          return accepted.request.id;
        }
      }

      return offerReq.id;
    });

    const now = clock();
    fleet.set(member.reg, {
      requestId: reqId,
      routeId: member.routeId,
      bedClass: member.bedClass,
      destinationHospitalId: member.destinationHospitalId,
      distKm: 0,
      totalKm,
      lastTickMs: now,
    });
    return reqId;
  }

  async function restartLoop(member, entry) {
    await store.transact((tx) => {
      const now = clock();
      const current = entry.requestId ? tx.request(entry.requestId) : null;
      if (current && current.state !== STATE.CANCELLED && current.state !== STATE.OCCUPIED) {
        const res = cancel(current, { now });
        if (res.changed) {
          if (res.effects?.length) tx.applyEffects(res.effects);
          tx.saveRequest(res.request);
          tx.audit({
            type: "REQUEST",
            reasonCode: "REQUEST_CANCELLED",
            requestId: res.request.id,
            hospitalId: res.request.acceptedHospitalId ?? undefined,
            fromState: current.state,
            toState: res.request.state,
            bedClass: res.request.bedClass,
          });
        }
      }
    });
    await ensureLockedMember(member);
  }

  async function tick() {
    if (!running) return;
    const now = clock();
    for (const member of members) {
      const entry = fleet.get(member.reg);
      if (!entry) {
        await ensureLockedMember(member).catch(() => null);
        continue;
      }

      const dtMs = Math.max(0, now - entry.lastTickMs);
      entry.lastTickMs = now;
      entry.distKm += (config.BACKGROUND_SPEED_KMH * dtMs) / 3_600_000;

      if (entry.distKm >= Math.max(0.2, entry.totalKm - 0.1)) {
        await restartLoop(member, entry).catch(() => null);
        continue;
      }

      const points = pointsFor(entry.routeId);
      const pos = pointAtDistance(points, entry.distKm);
      if (!pos) continue;

      await store
        .transact((tx) => {
          const req = entry.requestId ? tx.request(entry.requestId) : null;
          if (!req || req.state !== STATE.LOCKED) return;
          const destination = req.acceptedHospitalId
            ? tx.hospital(req.acceptedHospitalId)
            : null;
          const pinged = recordPing(
            req,
            { lat: pos.lat, lng: pos.lng, ts: now },
            { hospital: destination, now, config },
          );
          if (pinged.changed) {
            tx.note("PING");
            tx.saveRequest(pinged.request);
          }
        })
        .catch(() => null);
    }
  }

  async function bootstrap() {
    for (const member of members) {
      await ensureLockedMember(member);
    }
  }

  async function start() {
    if (running) return;
    running = true;
    if (!unsubscribe && typeof store.subscribe === "function") {
      unsubscribe = store.subscribe(({ requestIds }) => {
        scheduleAutoAcceptCheck(requestIds);
      });
    }
    await bootstrap();
    if (!timer) {
      timer = setInterval(() => {
        void tick();
      }, config.BACKGROUND_TICK_MS);
      timer.unref?.();
    }
  }

  function stop() {
    running = false;
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    for (const t of autoAcceptTimers.values()) clearTimeout(t);
    autoAcceptTimers.clear();
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function activeVehicles() {
    return [...fleet.keys()];
  }

  return { start, stop, tick, bootstrap, activeVehicles };
}
