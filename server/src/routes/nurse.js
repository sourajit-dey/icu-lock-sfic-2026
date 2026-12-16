import { Router } from "express";
import { z } from "zod";

import { nurseFree } from "../domain/pools.js";
import { createRateLimiter } from "../http/rateLimit.js";
import { presentPool } from "../http/presenters.js";
import { validateBody } from "../http/validate.js";

/**
 * Nurse "+1 Free" (AGENT.md §6, §13). The one-time signed action token is the
 * whole credential: one hospital, one bed class, one prompt. The store spends
 * the token in the same transaction as the bed change, so a replay returns
 * ACTION_ALREADY_CONSUMED and the count cannot move twice.
 */

const actionSchema = z.strictObject({
  token: z.string().trim().min(1).max(4096),
});

export function createNurseRoutes({ store, tokens, config, clock }) {
  const router = Router();
  const limiter = createRateLimiter({
    ...config.RATE_LIMITS.nurse,
    key: (req) => `nurse:${req.ip}`,
    clock,
  });

  router.post(
    "/action",
    limiter,
    validateBody(actionSchema),
    async (req, res) => {
      const payload = tokens.verifyNurseAction(req.body.token);
      const now = clock();

      const pool = await store.transact((tx) => {
        tx.consumeAction(payload.jti);
        const next = tx.updatePool(payload.hospitalId, payload.bedClass, (current) =>
          nurseFree(current, { at: now }),
        );
        tx.audit({
          type: "POOL",
          reasonCode: "NURSE_FREE",
          hospitalId: payload.hospitalId,
          bedClass: payload.bedClass,
        });
        return next;
      });

      res.json({
        hospitalId: payload.hospitalId,
        pool: presentPool(pool, now),
        serverTime: new Date(now).toISOString(),
        seq: store.seq,
      });
    },
  );

  return router;
}
