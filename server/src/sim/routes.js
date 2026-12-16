import { randomUUID } from "node:crypto";

import { Router } from "express";
import { z } from "zod";

import { etaTo } from "../domain/eta.js";
import {
  STATE,
  acceptOffer,
  cancel,
  createRequest,
  gateScan,
  lockBed,
  recordPing,
} from "../domain/state.js";
import { presentRequest } from "../http/presenters.js";
import { validateBody } from "../http/validate.js";
import { offerTopCandidates, rankRequest } from "../services/offering.js";

const SAMPLE_OFFERS = [
  { reg: "WB-02", bedClass: "L2_ICU", capability: null, dLat: 0.025, dLng: -0.028 },
  { reg: "WB-03", bedClass: "L2_ICU", capability: "NEURO_CT", dLat: -0.018, dLng: 0.032 },
  { reg: "WB-04", bedClass: "L3_VENT", capability: null, dLat: 0.014, dLng: -0.019 },
];

/**
 * Simulator-only routes (AGENT.md §11, §17.2). This router is mounted by
 * `app.js` only when `config.SIMULATOR` is true; with the simulator off the
 * paths fall through to the plain 404, so `/api/sim/*` does not exist.
 *
 * Controls require an admin JWT. The replay geometry endpoint is the one
 * exception: it serves fictional road polylines so the hero phone can drive
 * the route (AGENT.md §17.2 GPS replay), and it only exists in this router.
 */
export function createSimRoutes({
  auth,
  player,
  config,
  routes = {},
  story = null,
  store = null,
  tokens = null,
  clock = Date.now,
}) {
  const router = Router();

  /**
   * Ensures a hospital has multiple (up to 3) pending demo offers on load /
   * refresh so accidentally rejecting an offer during a live demo never leaves
   * the Hospital console empty.
   */
  if (store) {
    router.post("/hospital-offers", auth.requireHospital, async (req, res) => {
      const hospitalId = req.auth.hospitalId;

      // Step 1: cancel any OFFERED sample requests where this hospital no longer has a PENDING offer
      // (separate commit so memoryStore's committed `requests` map clears before creating replacements).
      await store.transact((tx) => {
        const now = clock();
        for (const sample of SAMPLE_OFFERS) {
          const existing = tx.activeRequestFor(sample.reg);
          if (!existing || existing.state !== STATE.OFFERED) continue;
          const hasPending = (existing.offers ?? []).some(
            (o) => o.hospitalId === hospitalId && o.status === "PENDING",
          );
          if (hasPending) continue;
          const cancelled = cancel(existing, { now });
          if (cancelled.changed) {
            tx.saveRequest(cancelled.request);
            tx.audit({
              type: "REQUEST",
              reasonCode: "REQUEST_CANCELLED",
              requestId: existing.id,
              fromState: existing.state,
              toState: STATE.CANCELLED,
              bedClass: existing.bedClass,
            });
          }
        }
      });

      // Step 2: create fresh sample offers for any empty slots.
      const createdIds = await store.transact((tx) => {
        const now = clock();
        const target = tx.hospital(hospitalId);
        if (!target) return [];

        const ids = [];
        for (const sample of SAMPLE_OFFERS) {
          const existing = tx.activeRequestFor(sample.reg);
          if (existing) {
            if (
              existing.state === STATE.OFFERED &&
              (existing.offers ?? []).some(
                (o) => o.hospitalId === hospitalId && o.status === "PENDING",
              )
            ) {
              ids.push(existing.id);
            }
            continue;
          }

          const gps = {
            lat: Number((target.coordinates.lat + sample.dLat).toFixed(5)),
            lng: Number((target.coordinates.lng + sample.dLng).toFixed(5)),
          };
          let request = createRequest({
            id: randomUUID(),
            vehicleReg: sample.reg,
            bedClass: sample.bedClass,
            capability: sample.capability,
            idempotencyKey: `sim-offer-${randomUUID()}`,
            now,
          });
          request = recordPing(request, { ...gps, ts: now }, { hospital: null, now, config }).request;

          const ranked = rankRequest({
            request,
            hospitals: tx.hospitals(),
            requests: tx.requests(),
            now,
            config,
          });
          const offered = offerTopCandidates(request, ranked.candidates, now, config);
          let finalReq = offered.request;
          if (!(finalReq.offers ?? []).some((o) => o.hospitalId === hospitalId)) {
            finalReq = {
              ...finalReq,
              state: STATE.OFFERED,
              offers: [
                ...(finalReq.offers ?? []),
                {
                  hospitalId,
                  offeredAt: now,
                  deadlineAt: now + config.ACK_SLA_SEC * 1000,
                  status: "PENDING",
                },
              ],
            };
          }

          tx.saveRequest(finalReq);
          tx.audit({
            type: "REQUEST",
            reasonCode: "REQUEST_CREATED",
            requestId: finalReq.id,
            fromState: STATE.CREATED,
            toState: finalReq.state,
            bedClass: finalReq.bedClass,
          });
          for (const oid of (finalReq.offers ?? []).map((o) => o.hospitalId)) {
            tx.audit({
              type: "OFFER",
              reasonCode: "OFFER_SENT",
              requestId: finalReq.id,
              hospitalId: oid,
              bedClass: finalReq.bedClass,
            });
          }
          ids.push(finalReq.id);
        }
        return ids;
      });
      res.json({ ok: true, offerRequestIds: createdIds });
    });

    router.post("/hospital-expire/:id", auth.requireHospital, async (req, res) => {
      const hospitalId = req.auth.hospitalId;
      const updated = await store.transact((tx) => {
        const now = clock();
        const request = tx.request(req.params.id);
        if (!request) {
          return { error: 404, code: "REQUEST_NOT_FOUND" };
        }
        if (request.acceptedHospitalId !== hospitalId) {
          return { error: 403, code: "FORBIDDEN_HOSPITAL" };
        }
        if (request.state !== STATE.LOCKED) {
          return { error: 409, code: "NOT_LOCKED" };
        }
        const expiresAt = now + 5000;
        const next = {
          ...request,
          lockExpiresAt: expiresAt,
          keepLockConfirmed: false,
          simulateExpiry: true,
          updatedAt: now,
        };
        tx.saveRequest(next);
        return { request: next, expiresAt };
      });

      if (updated.error) {
        res.status(updated.error).json({ error: updated.code });
        return;
      }
      res.json({
        ok: true,
        requestId: updated.request.id,
        lockExpiresAt: new Date(updated.expiresAt).toISOString(),
      });
    });

    router.post("/ambulance-lock/:id", auth.requireAmbulance, async (req, res) => {
      const outcome = await store.transact((tx) => {
        const now = clock();
        let current = tx.request(req.params.id);
        if (!current) return { error: 404, code: "REQUEST_NOT_FOUND" };
        if (current.vehicleReg !== req.auth.vehicleReg) {
          return { error: 403, code: "FORBIDDEN_VEHICLE" };
        }
        if (current.state === STATE.LOCKED) {
          return { request: current, now };
        }

        if (current.state === STATE.OFFERED) {
          const offer = (current.offers ?? []).find((o) => o.status === "PENDING");
          if (!offer) return { error: 409, code: "NO_PENDING_OFFER" };
          const hosp = tx.hospital(offer.hospitalId);
          const estimate = hosp
            ? etaTo(
                hosp,
                {
                  lastPing: current.lastPing,
                  smoothedSpeedKmh: current.smoothedSpeedKmh,
                  validPings: current.validPings,
                  anomalyFlag: current.anomalyFlag,
                },
                config,
              )
            : null;
          const accepted = acceptOffer(current, {
            hospitalId: offer.hospitalId,
            etaMin: estimate ? estimate.etaMin : current.etaMin,
            now,
            config,
            deferLock: true,
          });
          if (!accepted.changed) return { error: 409, code: accepted.reason };
          current = accepted.request;
          tx.saveRequest(current);
          tx.audit({
            type: "OFFER",
            reasonCode: "OFFER_ACCEPTED",
            requestId: current.id,
            hospitalId: offer.hospitalId,
            fromState: STATE.OFFERED,
            toState: current.state,
            bedClass: current.bedClass,
          });
        }

        if (current.state !== STATE.PRE_ACCEPTED) {
          return { error: 409, code: "NOT_READY_TO_LOCK" };
        }
        const locked = lockBed(current, { now, config });
        if (!locked.changed) return { error: 409, code: locked.reason };
        tx.applyEffects(locked.effects);
        tx.saveRequest(locked.request);
        tx.audit({
          type: "REQUEST",
          reasonCode: "LOCK",
          requestId: locked.request.id,
          hospitalId: locked.request.acceptedHospitalId,
          fromState: STATE.PRE_ACCEPTED,
          toState: STATE.LOCKED,
          bedClass: locked.request.bedClass,
        });
        return { request: locked.request, now };
      });

      if (outcome.error) {
        res.status(outcome.error).json({ error: outcome.code });
        return;
      }
      const pass = tokens?.passForRequest?.(outcome.request) ?? null;
      res.json({
        request: presentRequest(outcome.request, {
          role: "AMBULANCE",
          now: outcome.now,
          pass,
        }),
        serverTime: new Date(outcome.now).toISOString(),
        seq: store.seq,
      });
    });

    router.post("/ambulance-arrive/:id", auth.requireAmbulance, async (req, res) => {
      const outcome = await store.transact((tx) => {
        const now = clock();
        const current = tx.request(req.params.id);
        if (!current) return { error: 404, code: "REQUEST_NOT_FOUND" };
        if (current.vehicleReg !== req.auth.vehicleReg) {
          return { error: 403, code: "FORBIDDEN_VEHICLE" };
        }
        if (current.state === STATE.OCCUPIED) {
          return { request: current, now };
        }
        if (current.state !== STATE.LOCKED || !current.acceptedHospitalId) {
          return { error: 409, code: "NOT_LOCKED" };
        }
        const scanned = gateScan(current, {
          hospitalId: current.acceptedHospitalId,
          now,
        });
        if (!scanned.changed) return { error: 409, code: scanned.reason };
        tx.applyEffects(scanned.effects);
        tx.saveRequest(scanned.request);
        tx.audit({
          type: "GATE",
          reasonCode: "GATE_OCCUPY",
          requestId: scanned.request.id,
          hospitalId: scanned.request.acceptedHospitalId,
          fromState: STATE.LOCKED,
          toState: STATE.OCCUPIED,
          bedClass: scanned.request.bedClass,
        });
        return { request: scanned.request, now };
      });

      if (outcome.error) {
        res.status(outcome.error).json({ error: outcome.code });
        return;
      }
      res.json({
        request: presentRequest(outcome.request, {
          role: "AMBULANCE",
          now: outcome.now,
        }),
        serverTime: new Date(outcome.now).toISOString(),
        seq: store.seq,
      });
    });

    router.post("/ambulance-reset", auth.requireAmbulance, async (req, res) => {
      const outcome = await store.transact((tx) => {
        const now = clock();
        const current = tx.activeRequestFor(req.auth.vehicleReg);
        if (!current) return { cleared: false };
        const cancelled = cancel(current, { now });
        if (!cancelled.changed) return { cleared: false };
        if (cancelled.effects?.length) {
          tx.applyEffects(cancelled.effects);
        }
        tx.saveRequest(cancelled.request);
        tx.audit({
          type: "REQUEST",
          reasonCode: "REQUEST_CANCELLED",
          requestId: current.id,
          hospitalId: current.acceptedHospitalId ?? undefined,
          fromState: current.state,
          toState: STATE.CANCELLED,
          bedClass: current.bedClass,
        });
        return { cleared: true, requestId: current.id };
      });
      res.json({ ok: true, ...outcome, seq: store.seq });
    });
  }

  router.get("/routes", auth.requireAdmin, (_req, res) => {
    const byVehicle = {};
    for (const member of story?.cast ?? []) {
      if (!member.routeId) continue;
      const r =
        member.routeId === "R1" && routes.R1_SHORT
          ? routes.R1_SHORT
          : routes[member.routeId];
      if (r?.points) byVehicle[member.reg] = r.points;
    }
    res.json({ routes: byVehicle });
  });

  router.get("/replay/:routeId", (req, res) => {
    const requestedId = req.params.routeId;
    const route =
      requestedId === "R1" && routes.R1_SHORT
        ? routes.R1_SHORT
        : routes[requestedId];
    if (!route) {
      res.status(404).json({ error: "ROUTE_NOT_FOUND" });
      return;
    }
    res.json({
      routeId: requestedId,
      points: route.points,
      speedKmh: config.AVG_SPEED_KMH,
      // Live hand-done ?replay=R1 runs in real time (no speed-up) along a short ~3 km route
      scenarioSpeed: requestedId === "R1" && routes.R1_SHORT ? 1 : config.SCENARIO_SPEED,
    });
  });

  router.get("/status", auth.requireAdmin, (_req, res) => {
    res.json(player.status());
  });

  const speedSchema = z.strictObject({ speed: z.number().min(1).max(1000) });
  const autopilotSchema = z.strictObject({ autopilot: z.boolean() });

  router.post("/play", auth.requireAdmin, (_req, res) => {
    res.json(player.play());
  });

  router.post("/pause", auth.requireAdmin, (_req, res) => {
    res.json(player.pause());
  });

  router.post("/reset", auth.requireAdmin, async (_req, res) => {
    res.json(await player.resetStory());
  });

  router.post("/speed", auth.requireAdmin, validateBody(speedSchema), (req, res) => {
    res.json(player.setSpeed(req.body.speed));
  });

  router.post("/autopilot", auth.requireAdmin, validateBody(autopilotSchema), (req, res) => {
    res.json(player.setAutopilot(req.body.autopilot));
  });

  return router;
}
