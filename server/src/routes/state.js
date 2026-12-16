import { Router } from "express";

import { presentRequest, presentHospitalBrief } from "../http/presenters.js";
import { adminOverviewView, hospitalView } from "../http/views.js";

/**
 * `GET /` — the resync endpoint (AGENT.md §11). One shape per role, and
 * the same shape the P4 sockets send on reconnect, so a client has exactly one
 * code path for "catch me up".
 */

const iso = (value) => new Date(value).toISOString();

export function createStateRoutes({ store, tokens, config, clock }) {
  const router = Router();

  router.get("/", (req, res) => {
    const now = clock();

    if (req.auth.role === "AMBULANCE") {
      const request = store.activeRequestFor(req.auth.vehicleReg);
      res.json({
        role: "AMBULANCE",
        request: request
          ? presentRequest(request, {
              role: "AMBULANCE",
              now,
              pass: tokens.passForRequest(request),
            })
          : null,
        // Name and pin for the pass map. No bed counts (AGENT.md §12).
        hospitals: store.hospitals().map(presentHospitalBrief),
        seq: store.seq,
        serverTime: iso(now),
      });
      return;
    }

    if (req.auth.role === "HOSPITAL") {
      res.json(hospitalView(store, req.auth.hospitalId, now, config));
      return;
    }

    res.json(adminOverviewView(store, now, config));
  });

  return router;
}
