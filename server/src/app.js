import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";
import helmet from "helmet";
import cors from "cors";

import { config as defaultConfig } from "./config.js";
import { isFinal } from "./domain/state.js";
import { createAuth } from "./http/auth.js";
import { toHttpError } from "./http/errors.js";
import { createAdminRoutes } from "./routes/admin.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createGateRoutes } from "./routes/gate.js";
import { createHospitalRoutes } from "./routes/hospital.js";
import { createNurseRoutes } from "./routes/nurse.js";
import { createRequestRoutes } from "./routes/requests.js";
import { createStateRoutes } from "./routes/state.js";
import { createCredentials } from "./services/credentials.js";
import { createNotifier } from "./services/notifier.js";
import { createOcr } from "./services/ocr.js";
import { createPhotoStore } from "./services/photos.js";
import { createTokens } from "./services/tokens.js";
import { createMemoryStore } from "./store/memoryStore.js";

/**
 * Builds the Express app. Kept separate from `index.js` so tests can exercise
 * it with supertest without binding a port or installing signal handlers.
 *
 * Dependencies are injectable (store, credentials, tokens, clock) because P3's
 * tests need deterministic PINs and time. The defaults boot an empty, safe app:
 * no hospitals means no logins until `npm run reset` seeds them in P8.
 */
export function createApp({
  clock = Date.now,
  config = defaultConfig,
  store = createMemoryStore({ clock }),
  credentials = createCredentials(),
  tokens = createTokens({ config, clock }),
  notifier = createNotifier({ clock }),
  photos = createPhotoStore({ clock, ttlMs: config.PHOTO_TTL_MIN * 60_000 }),
  ocr = createOcr({ config }),
  simulator = null,
} = {}) {
  const app = express();
  const auth = createAuth({ tokens, credentials });

  // Render terminates TLS in front of us; rate limits key off the real client IP.
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(
    helmet({
      referrerPolicy: { policy: "strict-origin-when-cross-origin" },
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          // Map tiles and the Leaflet canvas. Scripts stay same-origin.
          "img-src": [
            "'self'",
            "data:",
            "blob:",
            "https://*.tile.openstreetmap.org",
            "https://*.basemaps.cartocdn.com",
            "https://*.google.com",
            "https://*.googleapis.com",
          ],
          // Socket.io (P4) and same-origin fetches.
          "connect-src": ["'self'", "ws:", "wss:"],
          // Leaflet positions markers with inline style attributes.
          "style-src": ["'self'", "'unsafe-inline'"],
        },
      },
    }),
  );
  app.use(
    cors({
      // Same-origin in production (the QR codes point at PUBLIC_BASE_URL);
      // permissive in development so a phone on the LAN or a Vite dev server works.
      origin: config.IS_PRODUCTION ? config.PUBLIC_BASE_URL : true,
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "1mb" }));

  // Operational data is live state: never let a proxy or the service worker
  // answer an API call from cache.
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "icu-lock",
      env: config.NODE_ENV,
      simulator: config.SIMULATOR,
      ...(config.SIMULATOR ? { scenarioSpeed: config.SCENARIO_SPEED } : {}),
      prototypeBanner: config.PROTOTYPE_BANNER,
      pingSec: config.PING_SEC,
      time: new Date().toISOString(),
    });
  });

  const deps = { store, credentials, tokens, config, clock, notifier, photos, ocr };

  app.use("/api", createAuthRoutes(deps));
  app.use("/api/requests", auth.requireAmbulance, createRequestRoutes(deps));
  app.use("/api/hospital", auth.requireHospital, createHospitalRoutes(deps));
  app.use("/api/gate", auth.requireHospital, createGateRoutes(deps));
  app.use("/api/nurse", createNurseRoutes(deps));
  app.use("/api/admin", auth.requireAdmin, createAdminRoutes(deps));
  app.use("/api/state", auth.requireAny, createStateRoutes(deps));

  // AGENT.md §11: there are no /api/demo/* or /api/dev/* routes, and /api/sim/*
  // only exists when SIMULATOR=true. The router is built by index.js (it needs
  // the listening port for loopback play) and injected here; without it - or
  // with the simulator off - these paths are a plain 404.
  if (config.SIMULATOR && simulator) {
    app.use("/api/sim", simulator);
  }
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "NOT_FOUND" });
  });

  // The Vite build is served from the same origin as the API. In development
  // (`npm run dev:web`) Vite proxies /api and /socket.io here instead. Tests and
  // a checkout without a build keep the plain 404 below.
  const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));
  if (existsSync(path.join(webDist, "index.html"))) {
    app.use(express.static(webDist, { index: "index.html" }));
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      if (!req.accepts("html")) return next();
      res.sendFile(path.join(webDist, "index.html"));
    });
  }

  app.use((_req, res) => {
    res.status(404).type("text/plain").send("Not found");
  });

  // eslint-disable-next-line no-unused-vars -- Express detects the error handler by arity.
  app.use((error, _req, res, _next) => {
    const mapped = toHttpError(error);
    if (mapped.status >= 500) console.error(error);
    res.status(mapped.status).json({ error: mapped.code });
  });

  // Slip photos are memory-only. A request that reaches a final state loses
  // its photo in the same commit cycle, before any live view can ask for it.
  store.subscribe(({ requestIds }) => {
    for (const requestId of requestIds) {
      const request = store.request(requestId);
      if (!request || isFinal(request.state)) {
        photos.removeByRequest(requestId);
      }
    }
  });

  // Handy for tests and for P4's sockets: the same objects the routes use.
  app.locals.store = store;
  app.locals.credentials = credentials;
  app.locals.tokens = tokens;
  app.locals.notifier = notifier;
  app.locals.config = config;
  app.locals.photos = photos;
  app.locals.ocr = ocr;

  return app;
}
