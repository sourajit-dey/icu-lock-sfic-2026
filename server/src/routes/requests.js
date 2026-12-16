import { randomUUID } from "node:crypto";

import { Router } from "express";
import multer from "multer";
import { z } from "zod";

import { DomainError } from "../domain/errors.js";
import { BED_CLASSES } from "../domain/pools.js";
import {
  STATE,
  cancel,
  createRequest,
  isFinal,
  lockFailed,
  recordPing,
} from "../domain/state.js";
import { createRateLimiter } from "../http/rateLimit.js";
import { presentRequest } from "../http/presenters.js";
import { validateBody } from "../http/validate.js";
import { isAllowedImageMime, sniffImageMime } from "../services/photos.js";
import { rankRequest, offerNextCandidates, offerTopCandidates } from "../services/offering.js";

/**
 * Ambulance-facing routes (AGENT.md §11). Every request is scoped by the
 * registration number inside the HMAC token; the id in the path is never
 * trusted on its own.
 */

const iso = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : null);

const capabilitySchema = z.enum(["NEURO_CT", "CARDIAC_CATH"]);

const vitalsSchema = z
  .strictObject({
    ageYears: z.number().int().min(0).max(130).optional(),
    sex: z.enum(["M", "F", "O"]).optional(),
    spo2: z.number().min(0).max(100).optional(),
    bp: z.string().max(20).optional(),
    pulse: z.number().int().min(0).max(300).optional(),
    gcs: z.number().int().min(3).max(15).optional(),
    temperatureC: z.number().min(20).max(45).optional(),
    chiefComplaint: z.string().max(200).optional(),
  })
  .partial();

const createRequestSchema = z
  .strictObject({
    bedClass: z.enum(BED_CLASSES),
    capability: capabilitySchema.nullish(),
    idempotencyKey: z.string().trim().min(8).max(128).nullish(),
    gps: z
      .strictObject({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .nullish(),
    unverifiedVitals: vitalsSchema.nullish(),
  });

const pingSchema = z
  .strictObject({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    ts: z.number().int().positive().optional(),
    seq: z.number().int().nonnegative().optional(),
  })
  .strict();

const cancelSchema = z.strictObject({}).nullish();

function requireOwned(request, auth) {
  if (!request) {
    throw new DomainError("REQUEST_NOT_FOUND", "No such request");
  }
  if (request.vehicleReg !== auth.vehicleReg) {
    throw new DomainError(
      "FORBIDDEN_REQUEST",
      "This request belongs to another vehicle",
    );
  }
  return request;
}

function candidateView(candidate) {
  return {
    hospitalId: candidate.hospitalId,
    name: candidate.name,
    etaMin: Number.isFinite(candidate.etaMin)
      ? Math.round(candidate.etaMin * 10) / 10
      : null,
    score: Math.round(candidate.score * 1000) / 1000,
    relaxed: candidate.relaxed,
  };
}

export function createRequestRoutes({ store, tokens, config, clock, photos, ocr }) {
  const router = Router();

  if (!photos || typeof photos.put !== "function") {
    throw new Error("createRequestRoutes needs a photo store");
  }
  if (!ocr || typeof ocr.extract !== "function") {
    throw new Error("createRequestRoutes needs an OCR service");
  }

  const uploadPhoto = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.PHOTO_MAX_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
      if (isAllowedImageMime(file.mimetype)) {
        callback(null, true);
        return;
      }
      callback(
        new DomainError("INVALID_IMAGE", "Photo must be a JPEG, PNG or WebP image"),
      );
    },
  }).single("photo");

  /** Translates multer's own error codes into the API's stable codes. */
  function acceptPhoto(req, res, next) {
    uploadPhoto(req, res, (error) => {
      if (!error) {
        next();
        return;
      }
      if (error instanceof DomainError) {
        next(error);
        return;
      }
      if (error.code === "LIMIT_FILE_SIZE") {
        next(
          new DomainError(
            "PHOTO_TOO_LARGE",
            `Photo must be ${Math.round(config.PHOTO_MAX_BYTES / (1024 * 1024))} MB or smaller`,
          ),
        );
        return;
      }
      if (error.code === "LIMIT_UNEXPECTED_FILE") {
        next(
          new DomainError(
            "PHOTO_REQUIRED",
            "Attach the slip photo in the photo field",
          ),
        );
        return;
      }
      next(new DomainError("INVALID_IMAGE", "The photo could not be read"));
    });
  }

  const createLimiter = createRateLimiter({
    ...config.RATE_LIMITS.ambulanceCreate,
    key: (req) => `create:${req.auth?.vehicleReg ?? req.ip}`,
    clock,
  });
  const pingLimiter = createRateLimiter({
    ...config.RATE_LIMITS.ping,
    key: (req) => `ping:${req.auth?.vehicleReg ?? req.ip}`,
    clock,
  });

  router.post(
    "/",
    createLimiter,
    validateBody(createRequestSchema),
    async (req, res) => {
      const { bedClass, capability = null, idempotencyKey = null, gps = null, unverifiedVitals = null } =
        req.body;
      const vehicleReg = req.auth.vehicleReg;

      const outcome = await store.transact((tx) => {
        const now = clock();

        if (idempotencyKey) {
          const prior = tx.requestByIdempotencyKey(vehicleReg, idempotencyKey);
          if (prior) {
            return { request: prior, replayed: true, candidates: [] };
          }
        }

        const active = tx.activeRequestFor(vehicleReg);
        if (active) {
          throw new DomainError(
            "ACTIVE_REQUEST_EXISTS",
            `Vehicle ${vehicleReg} already has an active request`,
          );
        }

        let request = createRequest({
          id: randomUUID(),
          vehicleReg,
          bedClass,
          capability,
          idempotencyKey,
          unverifiedVitals,
          now,
        });

        if (gps) {
          request = recordPing(
            request,
            { lat: gps.lat, lng: gps.lng, ts: now },
            { hospital: null, now, config },
          ).request;
        }

        const ranked = rankRequest({
          request,
          hospitals: tx.hospitals(),
          requests: tx.requests(),
          now,
          config,
        });
        const offered = offerTopCandidates(request, ranked.candidates, now, config);

        tx.saveRequest(offered.request);
        tx.audit({
          type: "REQUEST",
          reasonCode: "REQUEST_CREATED",
          requestId: offered.request.id,
          fromState: STATE.CREATED,
          toState: offered.request.state,
          bedClass,
        });
        for (const hospitalId of offered.offeredIds) {
          tx.audit({
            type: "OFFER",
            reasonCode: "OFFER_SENT",
            requestId: offered.request.id,
            hospitalId,
            bedClass,
          });
        }
        if (offered.request.state === STATE.REJECTED_ALL) {
          tx.audit({
            type: "REQUEST",
            reasonCode: "REJECTED_ALL",
            requestId: offered.request.id,
            toState: STATE.REJECTED_ALL,
            bedClass,
          });
        }

        return { request: offered.request, replayed: false, candidates: ranked.candidates };
      });

      const now = clock();
      res.status(outcome.replayed ? 200 : 201).json({
        request: presentRequest(outcome.request, {
          role: "AMBULANCE",
          now,
          pass: tokens.passForRequest(outcome.request),
        }),
        candidates: outcome.candidates.map(candidateView),
        replayed: outcome.replayed,
        serverTime: iso(now),
        seq: store.seq,
      });
    },
  );

  router.get("/:id", (req, res) => {
    const request = requireOwned(store.request(req.params.id), req.auth);
    const now = clock();
    res.json({
      request: presentRequest(request, {
        role: "AMBULANCE",
        now,
        pass: tokens.passForRequest(request),
      }),
      serverTime: iso(now),
      seq: store.seq,
    });
  });

  router.post(
    "/:id/ping",
    pingLimiter,
    validateBody(pingSchema),
    async (req, res) => {
      const outcome = await store.transact((tx) => {
        const now = clock();
        const request = requireOwned(tx.request(req.params.id), req.auth);
        tx.note("PING");

        const ts = req.body.ts ?? now;
        if (ts > now + 60_000 || ts < now - 15 * 60_000) {
          throw new DomainError(
            "INVALID_TIME",
            "Ping timestamp is too far from server time",
          );
        }

        const destination = request.acceptedHospitalId
          ? tx.hospital(request.acceptedHospitalId)
          : null;

        const pinged = recordPing(
          request,
          { lat: req.body.lat, lng: req.body.lng, ts },
          { hospital: destination, now, config },
        );

        let next = pinged.request;

        if (pinged.changed && pinged.effects.length > 0) {
          try {
            tx.applyEffects(pinged.effects);
          } catch (error) {
            if (error?.code !== "NO_VACANCY") throw error;

            const failed = lockFailed(
              { ...request, state: STATE.PRE_ACCEPTED },
              { hospitalId: request.acceptedHospitalId, now },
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
            next = refilled.request;
            tx.saveRequest(next);

            tx.audit({
              type: "REQUEST",
              reasonCode: "LOCK_FAILED",
              requestId: next.id,
              hospitalId: request.acceptedHospitalId,
              fromState: STATE.PRE_ACCEPTED,
              toState: next.state,
              bedClass: next.bedClass,
            });
            for (const hospitalId of refilled.escalatedIds) {
              tx.audit({
                type: "OFFER",
                reasonCode: "OFFER_SENT",
                requestId: next.id,
                hospitalId,
                bedClass: next.bedClass,
              });
            }
            if (next.state === STATE.REJECTED_ALL) {
              tx.audit({
                type: "REQUEST",
                reasonCode: "REJECTED_ALL",
                requestId: next.id,
                toState: STATE.REJECTED_ALL,
                bedClass: next.bedClass,
              });
            }
            return next;
          }
        }

        tx.saveRequest(next);
        if (pinged.changed && pinged.reason === "LOCKED") {
          tx.audit({
            type: "REQUEST",
            reasonCode: "LOCK",
            requestId: next.id,
            hospitalId: next.acceptedHospitalId,
            fromState: STATE.PRE_ACCEPTED,
            toState: STATE.LOCKED,
            bedClass: next.bedClass,
          });
        }
        return next;
      });

      const now = clock();
      res.json({
        request: presentRequest(outcome, {
          role: "AMBULANCE",
          now,
          pass: tokens.passForRequest(outcome),
        }),
        serverTime: iso(now),
        seq: store.seq,
      });
    },
  );

  router.post("/:id/photo", acceptPhoto, async (req, res) => {
    const file = req.file;
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw new DomainError(
        "PHOTO_REQUIRED",
        "Attach the slip photo in the photo field",
      );
    }

    // The multipart header is a hint; the bytes decide. A renamed text file
    // never reaches Gemini or the photo store.
    const mimeType = sniffImageMime(file.buffer);
    if (!mimeType) {
      throw new DomainError(
        "INVALID_IMAGE",
        "The file is not a JPEG, PNG or WebP image",
      );
    }

    const initial = requireOwned(store.request(req.params.id), req.auth);
    if (isFinal(initial.state)) {
      throw new DomainError("FINAL", "This request has ended");
    }

    // OCR happens outside the store transaction: a 4 second provider call must
    // not block every other request behind the single writer queue.
    let ocrOutcome;
    try {
      ocrOutcome = await ocr.extract({ buffer: file.buffer, mimeType });
    } catch {
      ocrOutcome = { ok: false, reason: "ERROR", result: null };
    }
    const ocrResult = ocrOutcome?.ok ? ocrOutcome.result : null;
    const fallbackReason = ocrResult ? null : (ocrOutcome?.reason ?? "ERROR");

    const photo = photos.put({
      requestId: initial.id,
      buffer: file.buffer,
      mimeType,
    });

    let previousRef = null;
    try {
      const outcome = await store.transact((tx) => {
        const current = requireOwned(tx.request(initial.id), req.auth);
        if (isFinal(current.state)) {
          throw new DomainError("FINAL", "This request has ended");
        }

        previousRef = current.photoRef ?? null;
        // The photo is the source of truth, but keep client-entered values for
        // fields the OCR could not read.
        const mergedVitals = ocrResult?.vitals
          ? { ...(current.unverifiedVitals ?? {}), ...ocrResult.vitals }
          : (current.unverifiedVitals ?? null);
        const next = {
          ...current,
          photoRef: photo.ref,
          unverifiedVitals: mergedVitals,
          updatedAt: clock(),
        };
        tx.saveRequest(next);
        return next;
      });

      if (previousRef && previousRef !== photo.ref) {
        photos.remove(previousRef);
      }

      const now = clock();
      res.json({
        request: presentRequest(outcome, {
          role: "AMBULANCE",
          now,
          pass: tokens.passForRequest(outcome),
        }),
        photo: {
          ref: photo.ref,
          mimeType: photo.mimeType,
          sizeBytes: photo.sizeBytes,
          createdAt: iso(photo.createdAt),
          expiresAt: iso(photo.expiresAt),
        },
        ocr: ocrResult
          ? {
              source: ocrResult.source,
              bedClass: ocrResult.bedClass,
              vitals: ocrResult.vitals,
            }
          : null,
        fallback: ocrResult === null,
        reason: fallbackReason,
        serverTime: iso(now),
        seq: store.seq,
      });
    } catch (error) {
      photos.remove(photo.ref);
      throw error;
    }
  });

  router.post(
    "/:id/cancel",
    validateBody(cancelSchema),
    async (req, res) => {
      const outcome = await store.transact((tx) => {
        const now = clock();
        const request = requireOwned(tx.request(req.params.id), req.auth);
        const result = cancel(request, { now });
        if (result.changed) {
          tx.applyEffects(result.effects);
          tx.saveRequest(result.request);
          for (const offer of request.offers) {
            if (offer.status === "PENDING") {
              tx.audit({
                type: "OFFER",
                reasonCode: "OFFER_CANCELLED",
                requestId: request.id,
                hospitalId: offer.hospitalId,
                bedClass: request.bedClass,
              });
            }
          }
          tx.audit({
            type: "REQUEST",
            reasonCode: "REQUEST_CANCELLED",
            requestId: request.id,
            fromState: request.state,
            toState: STATE.CANCELLED,
            bedClass: request.bedClass,
          });
        }
        return result.request;
      });

      const now = clock();
      res.json({
        request: presentRequest(outcome, { role: "AMBULANCE", now }),
        serverTime: iso(now),
        seq: store.seq,
      });
    },
  );

  return router;
}
