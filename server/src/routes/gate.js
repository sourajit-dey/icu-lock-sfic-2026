import { Router } from "express";
import { z } from "zod";

import { DomainError } from "../domain/errors.js";
import { STATE, gateScan } from "../domain/state.js";
import { presentRequest } from "../http/presenters.js";
import { validateBody } from "../http/validate.js";

/**
 * Gate scan (AGENT.md §13). The signed pass is the credential; the hospital JWT
 * decides who is allowed to accept it. The pass carries the lock epoch, so a
 * pass issued before an ER Full handoff is refused with PASS_STALE_EPOCH.
 */

const scanSchema = z.strictObject({
  pass: z.string().trim().min(1).max(4096),
});

export function createGateRoutes({ store, tokens, clock }) {
  const router = Router();

  router.post("/scan", validateBody(scanSchema), async (req, res) => {
    const hospitalId = req.auth.hospitalId;
    const claims = tokens.verifyPass(req.body.pass);

    if (claims.hospitalId !== hospitalId) {
      throw new DomainError(
        "PASS_WRONG_HOSPITAL",
        "This pass belongs to another hospital",
      );
    }

    const outcome = await store.transact((tx) => {
      const now = clock();
      const request = tx.request(claims.requestId);
      if (!request) throw new DomainError("REQUEST_NOT_FOUND", "No such request");

      const result = gateScan(request, {
        hospitalId,
        now,
        lockEpoch: claims.lockEpoch,
      });
      if (!result.changed) {
        throw new DomainError(result.reason, "This pass cannot be used now");
      }

      tx.applyEffects(result.effects);
      tx.saveRequest(result.request);
      tx.audit({
        type: "GATE",
        reasonCode: "GATE_OCCUPY",
        requestId: request.id,
        hospitalId,
        fromState: STATE.LOCKED,
        toState: STATE.OCCUPIED,
        bedClass: request.bedClass,
      });
      return result.request;
    });

    const now = clock();
    res.json({
      request: presentRequest(outcome, { role: "HOSPITAL", hospitalId, now }),
      serverTime: new Date(now).toISOString(),
      seq: store.seq,
    });
  });

  return router;
}
