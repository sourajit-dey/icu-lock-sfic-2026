import { Router } from "express";
import { z } from "zod";

import { DomainError } from "../domain/errors.js";
import { createRateLimiter } from "../http/rateLimit.js";
import { validateBody } from "../http/validate.js";

/**
 * PIN logins (AGENT.md §11, §13). Rate limited by hospital plus IP for staff and
 * by IP for the single admin account. A failed attempt is audited with a reason
 * code only: never the PIN, never free text.
 */

const hospitalLoginSchema = z
  .object({
    hospitalId: z.string().trim().min(1).max(100),
    pin: z.string().trim().min(1).max(64),
  })
  .strict();

const adminLoginSchema = z
  .object({
    pin: z.string().trim().min(1).max(64),
  })
  .strict();

export function createAuthRoutes({ store, credentials, tokens, config, clock }) {
  const router = Router();

  const hospitalLimiter = createRateLimiter({
    ...config.RATE_LIMITS.hospitalLogin,
    key: (req) => `h:${String(req.body?.hospitalId ?? "?")}:${req.ip}`,
    clock,
  });
  const adminLimiter = createRateLimiter({
    ...config.RATE_LIMITS.adminLogin,
    key: (req) => `a:${req.ip}`,
    clock,
  });

  router.post(
    "/hospital/login",
    hospitalLimiter,
    validateBody(hospitalLoginSchema),
    async (req, res) => {
      const { hospitalId, pin } = req.body;
      if (!credentials.checkHospitalPin(hospitalId, pin)) {
        // Only a known hospital id may enter the audit chain: otherwise a
        // failed login could smuggle free text into a trail that promises none.
        const known = credentials.hospitalIds().includes(hospitalId);
        await store.transact((tx) =>
          tx.audit({
            type: "AUTH",
            reasonCode: "LOGIN_FAILED",
            ...(known ? { hospitalId } : {}),
          }),
        );
        throw new DomainError("UNAUTHORIZED", "Wrong hospital id or PIN");
      }

      const token = tokens.issueHospitalToken(hospitalId);
      await store.transact((tx) =>
        tx.audit({ type: "AUTH", reasonCode: "LOGIN", hospitalId }),
      );

      res.json({
        token,
        role: "HOSPITAL",
        hospitalId,
        expiresInSec: config.JWT_TTL_MIN * 60,
      });
    },
  );

  router.post(
    "/admin/login",
    adminLimiter,
    validateBody(adminLoginSchema),
    async (req, res) => {
      if (!credentials.checkAdminPin(req.body.pin)) {
        await store.transact((tx) =>
          tx.audit({ type: "AUTH", reasonCode: "LOGIN_FAILED" }),
        );
        throw new DomainError("UNAUTHORIZED", "Wrong PIN");
      }

      const token = tokens.issueAdminToken();
      await store.transact((tx) =>
        tx.audit({ type: "AUTH", reasonCode: "LOGIN" }),
      );

      res.json({
        token,
        role: "ADMIN",
        expiresInSec: config.JWT_TTL_MIN * 60,
      });
    },
  );

  // Dev / simulator helper endpoint: returns current hospital and admin PINs
  // for one-click login autofill. Hidden (404) in strict production.
  if (!config.IS_PRODUCTION || config.SIMULATOR) {
    router.get("/pins", (_req, res) => {
      const pins = {};
      for (const hospitalId of credentials.hospitalIds()) {
        pins[hospitalId] = credentials.hospitalPinFor(hospitalId);
      }
      res.json({
        hospitalPins: pins,
        adminPin: credentials.adminPinFor(),
      });
    });
  }

  // Demo / simulator-only manual ambulance entry (step 2.1).
  // Hidden (404) when config.SIMULATOR is false so production accepts QR links only.
  if (config.SIMULATOR) {
    const enterLimiter = createRateLimiter({
      ...config.RATE_LIMITS.ambulanceEnter,
      key: (req) => `enter:${req.ip}`,
      clock,
    });
    const enterSchema = z.strictObject({
      ambulanceId: z.string().trim().min(1).max(32),
    });

    router.get("/ambulance/vehicles", (_req, res) => {
      res.json({ vehicles: credentials.vehicles() });
    });

    router.post(
      "/ambulance/enter",
      enterLimiter,
      validateBody(enterSchema),
      (req, res) => {
        const reg = req.body.ambulanceId.trim().toUpperCase();
        const registered = credentials.vehicles();
        if (registered.length === 0 || !registered.includes(reg)) {
          throw new DomainError("UNKNOWN_AMBULANCE", `Unknown ambulance ID: ${reg}`);
        }
        const token = tokens.issueAmbulanceToken(reg);
        res.json({
          token,
          vehicleReg: reg,
          replayRouteId: reg === config.BACKGROUND_HERO_REG ? config.BACKGROUND_HERO_REPLAY_ROUTE : null,
        });
      },
    );
  }

  return router;
}
