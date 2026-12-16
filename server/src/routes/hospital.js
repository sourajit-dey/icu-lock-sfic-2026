import { Router } from "express";
import { z } from "zod";

import { DomainError } from "../domain/errors.js";
import { etaTo } from "../domain/eta.js";
import { BED_CLASSES, VERIFIED_BY, freeBed, setCounts, takeBed, verify } from "../domain/pools.js";
import {
  STATE,
  acceptOffer,
  erFull,
  lockBed,
  lockFailed,
  release,
  rejectOffer,
} from "../domain/state.js";
import { presentPool, presentRequest, maySeeClinical } from "../http/presenters.js";
import { validateBody } from "../http/validate.js";
import { hospitalView } from "../http/views.js";
import { offerNextCandidates, rankRequest } from "../services/offering.js";

/**
 * Hospital console routes (AGENT.md §11). The hospital id always comes from the
 * JWT; a body or path id is only a lookup key, so hospital A cannot act for B.
 */

const iso = (value) => new Date(value).toISOString();
const BED_CLASS_SET = new Set(BED_CLASSES);

const adjustSchema = z.strictObject({
  delta: z.union([z.literal(1), z.literal(-1)]),
});

const setSchema = z.strictObject({
  capacity: z.number().int().min(0).max(10_000),
  occupied: z.number().int().min(0).max(10_000),
});

const erFullSchema = z.strictObject({
  sisterHospitalId: z.string().trim().min(1).max(100),
});

function requireBedClass(value) {
  if (!BED_CLASS_SET.has(value)) {
    throw new DomainError(
      "INVALID_BED_CLASS",
      `bedClass must be one of ${BED_CLASSES.join(", ")}`,
    );
  }
  return value;
}

function requireHospitalRequest(request, hospitalId) {
  if (!request) throw new DomainError("REQUEST_NOT_FOUND", "No such request");
  if (request.acceptedHospitalId !== hospitalId) {
    throw new DomainError(
      "FORBIDDEN_HOSPITAL",
      "This request is not held by your hospital",
    );
  }
  return request;
}

function trackingOf(request) {
  return {
    lastPing: request.lastPing,
    smoothedSpeedKmh: request.smoothedSpeedKmh,
    validPings: request.validPings,
    anomalyFlag: request.anomalyFlag,
  };
}

function auditOfferSent(tx, request, hospitalId) {
  tx.audit({
    type: "OFFER",
    reasonCode: "OFFER_SENT",
    requestId: request.id,
    hospitalId,
    bedClass: request.bedClass,
  });
}

export function createHospitalRoutes({ store, config, clock, photos }) {
  const router = Router();

  if (!photos || typeof photos.get !== "function") {
    throw new Error("createHospitalRoutes needs a photo store");
  }

  /* ------------------------------------------------------------------------
     Incoming offers and the console view
     ---------------------------------------------------------------------- */

  router.get("/offers", (req, res) => {
    const now = clock();
    res.json(hospitalView(store, req.auth.hospitalId, now, config));
  });

  router.get("/offers/:id/photo", (req, res) => {
    const hospitalId = req.auth.hospitalId;
    const request = store.request(req.params.id);
    if (!request) {
      throw new DomainError("REQUEST_NOT_FOUND", "No such request");
    }
    if (!maySeeClinical(request, { role: "HOSPITAL", hospitalId })) {
      throw new DomainError(
        "FORBIDDEN_HOSPITAL",
        "This request was not offered to your hospital",
      );
    }

    const photo = request.photoRef ? photos.get(request.photoRef) : null;
    if (!photo) {
      throw new DomainError(
        "PHOTO_GONE",
        "The slip photo is no longer available",
      );
    }

    const extension =
      photo.mimeType === "image/png"
        ? "png"
        : photo.mimeType === "image/webp"
          ? "webp"
          : "jpg";
    res.set({
      "Content-Type": photo.mimeType,
      "Content-Length": String(photo.sizeBytes),
      "Content-Disposition": `inline; filename="slip.${extension}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.send(photo.buffer);
  });

  router.post("/offers/:id/accept", async (req, res) => {
    const hospitalId = req.auth.hospitalId;

    const outcome = await store.transact((tx) => {
      const now = clock();
      const request = tx.request(req.params.id);
      if (!request) throw new DomainError("REQUEST_NOT_FOUND", "No such request");

      const alreadyMine =
        request.acceptedHospitalId === hospitalId &&
        (request.state === STATE.PRE_ACCEPTED || request.state === STATE.LOCKED);

      if (alreadyMine) {
        return {
          request,
          locked: request.state === STATE.LOCKED,
          lockFailed: false,
        };
      }

      const offer = request.offers.find(
        (candidate) =>
          candidate.hospitalId === hospitalId && candidate.status === "PENDING",
      );
      if (!offer) {
        throw new DomainError(
          "FORBIDDEN_HOSPITAL",
          "This offer is not open to your hospital",
        );
      }

      const hospital = tx.hospital(hospitalId);
      const estimate = etaTo(hospital, trackingOf(request), config);
      const etaMin = estimate ? estimate.etaMin : request.etaMin;

      const accepted = acceptOffer(request, {
        hospitalId,
        etaMin,
        now,
        config,
      });
      if (!accepted.changed) {
        throw new DomainError(accepted.reason, "This offer cannot be accepted now");
      }

      if (accepted.effects.some((effect) => effect.type === "LOCK_BED")) {
        try {
          tx.applyEffects(accepted.effects);
        } catch (error) {
          if (error?.code !== "NO_VACANCY") throw error;

          const failed = lockFailed(
            { ...accepted.request, state: STATE.PRE_ACCEPTED, lockExpiresAt: null },
            { hospitalId, now },
          );
          const ranked = rankRequest({
            request: failed.request,
            hospitals: tx.hospitals(),
            requests: tx.requests(),
            now,
            config,
          });
          const refilled = offerNextCandidates(
            failed.request,
            ranked.candidates,
            now,
            { limit: config.OFFER_FANOUT, config },
          );

          tx.saveRequest(refilled.request);
          tx.audit({
            type: "OFFER",
            reasonCode: "OFFER_ACCEPTED",
            requestId: request.id,
            hospitalId,
            fromState: STATE.OFFERED,
            toState: STATE.PRE_ACCEPTED,
            bedClass: request.bedClass,
          });
          tx.audit({
            type: "REQUEST",
            reasonCode: "LOCK_FAILED",
            requestId: request.id,
            hospitalId,
            fromState: STATE.PRE_ACCEPTED,
            toState: refilled.request.state,
            bedClass: request.bedClass,
          });
          for (const nextHospitalId of refilled.escalatedIds) {
            auditOfferSent(tx, refilled.request, nextHospitalId);
          }
          if (refilled.request.state === STATE.REJECTED_ALL) {
            tx.audit({
              type: "REQUEST",
              reasonCode: "REJECTED_ALL",
              requestId: request.id,
              toState: STATE.REJECTED_ALL,
              bedClass: request.bedClass,
            });
          }

          return { request: refilled.request, locked: false, lockFailed: true };
        }
      }

      tx.saveRequest(accepted.request);
      tx.audit({
        type: "OFFER",
        reasonCode: "OFFER_ACCEPTED",
        requestId: request.id,
        hospitalId,
        fromState: STATE.OFFERED,
        toState: accepted.request.state,
        bedClass: request.bedClass,
      });
      if (accepted.request.state === STATE.LOCKED) {
        tx.audit({
          type: "REQUEST",
          reasonCode: "LOCK",
          requestId: request.id,
          hospitalId,
          fromState: STATE.OFFERED,
          toState: STATE.LOCKED,
          bedClass: request.bedClass,
        });
      }

      return {
        request: accepted.request,
        locked: accepted.request.state === STATE.LOCKED,
        lockFailed: false,
      };
    });

    const now = clock();
    res.json({
      request: presentRequest(outcome.request, {
        role: "HOSPITAL",
        hospitalId,
        now,
      }),
      locked: outcome.locked,
      lockFailed: outcome.lockFailed,
      serverTime: iso(now),
      seq: store.seq,
    });
  });

  router.post("/offers/:id/reject", async (req, res) => {
    const hospitalId = req.auth.hospitalId;

    const outcome = await store.transact((tx) => {
      const now = clock();
      const request = tx.request(req.params.id);
      if (!request) throw new DomainError("REQUEST_NOT_FOUND", "No such request");
      if (request.state !== STATE.OFFERED) {
        throw new DomainError("NOT_OFFERED", "This request is not open for a response");
      }

      const offer = request.offers.find(
        (candidate) =>
          candidate.hospitalId === hospitalId && candidate.status === "PENDING",
      );
      if (!offer) {
        throw new DomainError(
          "FORBIDDEN_HOSPITAL",
          "This offer is not open to your hospital",
        );
      }

      // If this is the last pending offer, line up the next ranked hospital in
      // the same transaction, so the driver never sees an empty board.
      let working = request;
      let escalatedIds = [];
      const pending = request.offers.filter((candidate) => candidate.status === "PENDING");
      if (pending.length === 1) {
        const ranked = rankRequest({
          request,
          hospitals: tx.hospitals(),
          requests: tx.requests(),
          now,
          config,
        });
        const refill = offerNextCandidates(request, ranked.candidates, now, {
          limit: 1,
          config,
          giveUpWhenEmpty: false,
        });
        working = refill.request;
        escalatedIds = refill.escalatedIds;
      }

      const rejected = rejectOffer(working, { hospitalId, now });
      if (!rejected.changed) {
        throw new DomainError("NOT_OFFERED", "This offer cannot be rejected now");
      }

      tx.saveRequest(rejected.request);
      for (const nextHospitalId of escalatedIds) {
        auditOfferSent(tx, rejected.request, nextHospitalId);
      }
      tx.audit({
        type: "OFFER",
        reasonCode: "OFFER_REJECTED",
        requestId: request.id,
        hospitalId,
        fromState: STATE.OFFERED,
        toState: rejected.request.state,
        bedClass: request.bedClass,
      });
      if (rejected.request.state === STATE.REJECTED_ALL) {
        tx.audit({
          type: "REQUEST",
          reasonCode: "REJECTED_ALL",
          requestId: request.id,
          toState: STATE.REJECTED_ALL,
          bedClass: request.bedClass,
        });
      }

      return rejected.request;
    });

    const now = clock();
    res.json({
      request: presentRequest(outcome, { role: "HOSPITAL", hospitalId, now }),
      serverTime: iso(now),
      seq: store.seq,
    });
  });

  /* ------------------------------------------------------------------------
     Handoff, watchdog answer, release
     ---------------------------------------------------------------------- */

  router.post("/requests/:id/lock", async (req, res) => {
    const hospitalId = req.auth.hospitalId;

    const outcome = await store.transact((tx) => {
      const now = clock();
      const existing = requireHospitalRequest(tx.request(req.params.id), hospitalId);
      if (existing.state === STATE.LOCKED) {
        return { request: existing, locked: true, lockFailed: false };
      }

      const locked = lockBed(existing, { now, config });
      if (!locked.changed) {
        throw new DomainError(locked.reason, "This request cannot be locked right now");
      }

      try {
        tx.applyEffects(locked.effects);
      } catch (error) {
        if (error?.code !== "NO_VACANCY") throw error;

        const failed = lockFailed(existing, { hospitalId, now });
        const ranked = rankRequest({
          request: failed.request,
          hospitals: tx.hospitals(),
          requests: tx.requests(),
          now,
          config,
        });
        const refilled = offerNextCandidates(
          failed.request,
          ranked.candidates,
          now,
          { limit: config.OFFER_FANOUT, config },
        );

        tx.saveRequest(refilled.request);
        tx.audit({
          type: "REQUEST",
          reasonCode: "LOCK_FAILED",
          requestId: existing.id,
          hospitalId,
          fromState: STATE.PRE_ACCEPTED,
          toState: refilled.request.state,
          bedClass: existing.bedClass,
        });
        for (const nextHospitalId of refilled.escalatedIds) {
          auditOfferSent(tx, refilled.request, nextHospitalId);
        }
        return { request: refilled.request, locked: false, lockFailed: true };
      }

      tx.saveRequest(locked.request);
      tx.audit({
        type: "REQUEST",
        reasonCode: "LOCK",
        requestId: existing.id,
        hospitalId,
        fromState: STATE.PRE_ACCEPTED,
        toState: STATE.LOCKED,
        bedClass: existing.bedClass,
      });

      return { request: locked.request, locked: true, lockFailed: false };
    });

    const now = clock();
    res.json({
      request: presentRequest(outcome.request, { role: "HOSPITAL", hospitalId, now }),
      locked: outcome.locked,
      lockFailed: outcome.lockFailed,
      serverTime: iso(now),
      seq: store.seq,
    });
  });

  router.post(
    "/requests/:id/er-full",
    validateBody(erFullSchema),
    async (req, res) => {
      const hospitalId = req.auth.hospitalId;

      const outcome = await store.transact((tx) => {
        const now = clock();
        const request = requireHospitalRequest(tx.request(req.params.id), hospitalId);
        const sisterHospitalId = req.body.sisterHospitalId;
        const sister = tx.hospital(sisterHospitalId);
        if (!sister.pools[request.bedClass]) {
          throw new DomainError(
            "UNKNOWN_POOL",
            `The sister hospital has no ${request.bedClass} pool`,
          );
        }

        const result = erFull(request, {
          hospitalId,
          sisterHospitalId,
          deadlineAt: now + config.ACK_SLA_SEC * 1000,
          now,
        });
        if (!result.changed) {
          throw new DomainError(result.reason, "This request cannot be handed off now");
        }

        tx.applyEffects(result.effects);
        tx.saveRequest(result.request);
        tx.audit({
          type: "ER_FULL",
          reasonCode: "ER_FULL",
          requestId: request.id,
          hospitalId,
          fromState: request.state,
          toState: STATE.OFFERED,
          bedClass: request.bedClass,
        });
        return result.request;
      });

      const now = clock();
      res.json({
        request: presentRequest(outcome, { role: "HOSPITAL", hospitalId, now }),
        serverTime: iso(now),
        seq: store.seq,
      });
    },
  );

  router.post("/requests/:id/keep-lock", async (req, res) => {
    const hospitalId = req.auth.hospitalId;

    const outcome = await store.transact((tx) => {
      const now = clock();
      const request = requireHospitalRequest(tx.request(req.params.id), hospitalId);
      if (request.state !== STATE.LOCKED) {
        throw new DomainError("NOT_LOCKED", "Only a locked bed can be kept");
      }
      const next = {
        ...request,
        keepLockConfirmed: true,
        simulateExpiry: false,
        updatedAt: now,
      };
      tx.saveRequest(next);
      tx.audit({
        type: "WATCHDOG",
        reasonCode: "KEEP_LOCK",
        requestId: request.id,
        hospitalId,
        bedClass: request.bedClass,
      });
      return next;
    });

    const now = clock();
    res.json({
      request: presentRequest(outcome, { role: "HOSPITAL", hospitalId, now }),
      serverTime: iso(now),
      seq: store.seq,
    });
  });

  router.post("/requests/:id/release", async (req, res) => {
    const hospitalId = req.auth.hospitalId;

    const outcome = await store.transact((tx) => {
      const now = clock();
      const request = requireHospitalRequest(tx.request(req.params.id), hospitalId);
      const result = release(request, { reason: STATE.EXPIRED, now });
      if (!result.changed) {
        throw new DomainError(result.reason, "This bed is not locked");
      }
      tx.applyEffects(result.effects);
      tx.saveRequest(result.request);
      tx.audit({
        type: "REQUEST",
        reasonCode: "REQUEST_EXPIRED",
        requestId: request.id,
        hospitalId,
        fromState: STATE.LOCKED,
        toState: STATE.EXPIRED,
        bedClass: request.bedClass,
      });
      return result.request;
    });

    const now = clock();
    res.json({
      request: presentRequest(outcome, { role: "HOSPITAL", hospitalId, now }),
      serverTime: iso(now),
      seq: store.seq,
    });
  });

  /* ------------------------------------------------------------------------
     Bed counts (AGENT.md §6)
     ---------------------------------------------------------------------- */

  router.post("/pools/:bedClass/verify", async (req, res) => {
    const hospitalId = req.auth.hospitalId;
    const bedClass = requireBedClass(req.params.bedClass);
    const now = clock();

    const pool = await store.transact((tx) => {
      const next = tx.updatePool(hospitalId, bedClass, (current) =>
        verify(current, { at: now, by: VERIFIED_BY.NODAL }),
      );
      tx.audit({ type: "POOL", reasonCode: "NODAL_VERIFY", hospitalId, bedClass });
      return next;
    });

    res.json({ pool: presentPool(pool, now), serverTime: iso(now), seq: store.seq });
  });

  router.post(
    "/pools/:bedClass/adjust",
    validateBody(adjustSchema),
    async (req, res) => {
      const hospitalId = req.auth.hospitalId;
      const bedClass = requireBedClass(req.params.bedClass);
      const { delta } = req.body;
      const now = clock();

      const pool = await store.transact((tx) => {
        const next = tx.updatePool(hospitalId, bedClass, (current) =>
          delta === 1
            ? freeBed(current, { at: now, by: VERIFIED_BY.NODAL })
            : takeBed(current, { at: now, by: VERIFIED_BY.NODAL }),
        );
        tx.audit({ type: "POOL", reasonCode: "NODAL_ADJUST", hospitalId, bedClass });
        return next;
      });

      res.json({ pool: presentPool(pool, now), serverTime: iso(now), seq: store.seq });
    },
  );

  router.post(
    "/pools/:bedClass/set",
    validateBody(setSchema),
    async (req, res) => {
      const hospitalId = req.auth.hospitalId;
      const bedClass = requireBedClass(req.params.bedClass);
      const now = clock();

      const pool = await store.transact((tx) => {
        const next = tx.updatePool(hospitalId, bedClass, (current) =>
          setCounts(
            current,
            { capacity: req.body.capacity, occupied: req.body.occupied },
            { at: now, by: VERIFIED_BY.NODAL },
          ),
        );
        tx.audit({ type: "POOL", reasonCode: "NODAL_SET", hospitalId, bedClass });
        return next;
      });

      res.json({ pool: presentPool(pool, now), serverTime: iso(now), seq: store.seq });
    },
  );

  return router;
}
