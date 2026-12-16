import { Router } from "express";

import { presentAlert } from "../http/presenters.js";
import { adminOverviewView } from "../http/views.js";
import { deriveAlerts } from "../services/alerts.js";

/**
 * Admin console routes (AGENT.md §11, §16.3). Read-only by design: the admin can
 * see everything and anchor the audit chain, but cannot change a bed count. The
 * routes only exist behind an ADMIN JWT, and every payload is redacted of vitals
 * and photos by the presenters.
 */

const iso = (value) => new Date(value).toISOString();

export function createAdminRoutes({ store, config, clock }) {
  const router = Router();

  router.get("/overview", (req, res) => {
    const now = clock();
    res.json(adminOverviewView(store, now, config));
  });

  router.get("/alerts", (req, res) => {
    const now = clock();
    const snapshot = store.snapshot();
    const alerts = deriveAlerts({
      hospitals: snapshot.hospitals,
      requests: snapshot.requests,
      now,
      config,
    });
    res.json({
      alerts: alerts.map(presentAlert),
      seq: snapshot.seq,
      serverTime: iso(now),
    });
  });

  router.get("/audit", (req, res) => {
    const events = store.audit.all().map((event) => ({
      ...event,
      timestamp: iso(event.timestamp),
    }));
    res.json({ events, seq: store.seq, serverTime: iso(clock()) });
  });

  router.post("/audit/verify", (req, res) => {
    const result = store.audit.verify();
    res.json({
      ...result,
      anchor: store.audit.latestAnchor(),
      seq: store.seq,
      serverTime: iso(clock()),
    });
  });

  router.post("/audit/anchor", async (req, res) => {
    const anchor = store.audit.anchor();
    await store.transact((tx) =>
      tx.audit({ type: "AUDIT", reasonCode: "AUDIT_ANCHOR" }),
    );
    res.json({
      anchor,
      seq: store.seq,
      serverTime: iso(clock()),
    });
  });

  return router;
}
