import "dotenv/config";

import { createServer } from "node:http";

/**
 * Boots the server. The config module is imported dynamically so a bad
 * environment produces one readable paragraph and exit code 1, not a stack
 * trace - and so the secrets guard runs before any other module (routes, store,
 * sockets) gets a chance to read a half-valid environment.
 */
async function main() {
  let config;
  try {
    ({ config } = await import("./config.js"));
  } catch (error) {
    if (error?.code !== "CONFIG_INVALID") throw error;
    console.error(`\n${error.message}\n`);
    console.error(
      "Fix .env (see .env.example). Generate strong secrets with: npm run secrets\n",
    );
    process.exit(1);
  }

  const { createApp } = await import("./app.js");
  const { createWatchdog } = await import("./services/watchdog.js");
  const { createRealtime } = await import("./sockets/index.js");
  const { Server } = await import("socket.io");
  const { existsSync, readFileSync, writeFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { createCredentials, generateCredentials } = await import("./services/credentials.js");
  const { createTokens } = await import("./services/tokens.js");
  const { createMemoryStore } = await import("./store/memoryStore.js");
  const { createEventLog } = await import("./store/eventLog.js");
  const {
    SEED_LOCAL_PATH,
    hospitalsFromWorld,
    hospitalsFromSeedConfig,
    loadWorld,
    loadSeedConfig,
    loadStory,
    loadAllRoutes,
  } = await import("./sim/seed.js");

  // Seeding (AGENT.md §17.1): `npm run reset` writes data/seed.local.json -
  // hospitals, PINs and the vehicle allowlist - and the next start rebuilds
  // the in-memory world from it. Without the file the server still boots
  // empty and safe (it simply has nobody to log in as) until reset runs.
  const bootNow = Date.now();
  let hospitals = [];
  let credentials = createCredentials();
  const freshHospitals = (now) => {
    if (config.SIMULATOR) return hospitalsFromWorld(loadWorld(), now);
    return hospitalsFromSeedConfig(loadSeedConfig(), { center: config.SEED_CENTER, now });
  };
  if (existsSync(SEED_LOCAL_PATH)) {
    const seed = JSON.parse(readFileSync(SEED_LOCAL_PATH, "utf8"));
    hospitals = (seed.hospitals ?? []).map((hospital) => ({
      ...hospital,
      pools: Object.fromEntries(
        Object.entries(hospital.pools ?? {}).map(([bedClass, pool]) => [
          bedClass,
          { ...pool, verifiedAt: bootNow - (pool.verifiedAgoMin ?? 0) * 60_000 },
        ]),
      ),
    }));
    // verifiedAgoMin is reset/export bookkeeping, not store state.
    for (const hospital of hospitals) {
      for (const pool of Object.values(hospital.pools)) delete pool.verifiedAgoMin;
    }
    credentials = createCredentials({
      hospitalPins: seed.hospitalPins ?? {},
      adminPin: seed.adminPin ?? null,
      // seed.local.json stores {reg, token, url} per vehicle (scripts need the
      // token); the allowlist itself is just the registrations.
      vehicles: (seed.vehicles ?? []).map((vehicle) =>
        typeof vehicle === "string" ? vehicle : vehicle.reg,
      ),
    });
  } else if (config.SIMULATOR) {
    // Cloud hosts like Render may run `npm run build` without `npm run reset`
    // (or lose data/seed.local.json across ephemeral disks). Seed the story
    // world in memory automatically so simulator deployments boot ready to use.
    hospitals = freshHospitals(bootNow);
    const story = loadStory();
    const vehicles = (story.cast ?? []).map((member) => member.reg);
    credentials = generateCredentials({
      hospitalIds: hospitals.map((hospital) => hospital.id),
      vehicles,
    });
  }

  const anchorsPath = path.resolve(config.ANCHORS_LOG_PATH);
  const eventLog = createEventLog({ clock: Date.now, anchorsPath });
  const store = createMemoryStore({ hospitals, eventLog, clock: Date.now });
  const tokens = createTokens({ config, clock: Date.now });

  // The scenario player (only with SIMULATOR=true, §17.2). It drives the real
  // API over loopback, so it needs the port the server ends up on.
  let simBaseUrl = null;
  let simulator = null;
  let backgroundFleet = null;
  if (config.SIMULATOR) {
    const { createSimPlayer } = await import("./sim/player.js");
    const { createSimRoutes } = await import("./sim/routes.js");
    const { createBackgroundFleet } = await import("./sim/background.js");
    const { createAuth } = await import("./http/auth.js");
    const routes = loadAllRoutes();
    const story = loadStory();
    backgroundFleet = createBackgroundFleet({
      store,
      config,
      clock: Date.now,
      story,
      routes,
    });
    const player = createSimPlayer({
      tokens,
      config,
      story,
      routes,
      getBaseUrl: () => simBaseUrl,
      makeFreshHospitals: freshHospitals,
      resetWorld: async (fresh) => {
        store.resetHospitals(fresh);
        writeFileSync(anchorsPath, "", "utf8");
        eventLog.anchor();
        await backgroundFleet.bootstrap();
      },
    });
    simulator = createSimRoutes({
      auth: createAuth({ tokens, credentials }),
      player,
      config,
      routes,
      story,
      store,
      tokens,
      clock: Date.now,
    });
  }

  const app = createApp({ store, credentials, tokens, simulator });
  const server = createServer(app);

  const io = new Server(server, {
    serveClient: false,
    cors: {
      origin: config.IS_PRODUCTION ? config.PUBLIC_BASE_URL : true,
      credentials: true,
    },
  });
  const realtime = createRealtime({
    io,
    store: app.locals.store,
    tokens: app.locals.tokens,
    credentials: app.locals.credentials,
    config,
    clock: Date.now,
  });
  const watchdog = createWatchdog({
    store: app.locals.store,
    config,
    clock: Date.now,
    notifier: app.locals.notifier,
  });
  watchdog.start();
  app.locals.photos.start();

  // Audit anchors: on demand from the admin console, and hourly (§14).
  const anchorTimer = setInterval(
    () => {
      try {
        eventLog.anchor();
      } catch {
        /* the next tick retries; anchoring must never stop the server */
      }
    },
    Math.max(1, config.ANCHOR_INTERVAL_MIN) * 60_000,
  );
  anchorTimer.unref?.();

  server.on("error", (error) => {
    console.error(`Could not start the server: ${error.message}`);
    process.exit(1);
  });

  server.listen(config.PORT, () => {
    simBaseUrl = `http://127.0.0.1:${config.PORT}`;
    const local = `http://localhost:${config.PORT}`;
    console.log(`icu-lock  ${config.NODE_ENV}`);
    console.log(`  url       ${local}`);
    console.log(`  public    ${config.PUBLIC_BASE_URL}`);
    console.log(
      `  simulator ${config.SIMULATOR ? `on (scenario speed ${config.SCENARIO_SPEED}x)` : "off"}`,
    );
    console.log(
      `  ocr       ${config.OCR_MODE}${config.OCR_MODE === "gemini" ? ` (${config.GEMINI_MODEL})` : ""}`,
    );
    console.log(`  health    ${local}/api/health`);
    if (hospitals.length === 0) {
      console.log("  seed      none - run `npm run reset` before presenting");
    } else {
      console.log(`  seed      ${hospitals.length} hospitals, ${credentials.vehicles().length} ambulances`);
    }
    if (backgroundFleet && hospitals.length > 0) {
      backgroundFleet.start().then(() => {
        console.log(`  fleet     ${backgroundFleet.activeVehicles().length} looping background ambulances (${backgroundFleet.activeVehicles().join(", ")})`);
      }).catch((error) => {
        console.error(`  fleet     failed to start: ${error.message}`);
      });
    }
  });

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.log(`\n${signal} received, closing the server.`);
    backgroundFleet?.stop();
    watchdog.stop();
    realtime.close();
    app.locals.photos.stop();
    io.close(() => process.exit(0));
    // Do not hang forever on a stuck keep-alive connection.
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
