import { createServer } from "node:http";

import jwt from "jsonwebtoken";
import { io as clientIo } from "socket.io-client";
import { Server } from "socket.io";
import { afterEach, describe, expect, it } from "vitest";
import supertest from "supertest";

import { createRealtime } from "../src/sockets/index.js";
import { createFixture } from "./helpers/api.js";

/**
 * Socket.io acceptance tests (AGENT.md §12, §19): room isolation, snapshot and
 * resync, auth expiry, and the live payloads that keep admin free of clinical
 * detail. Each test owns an ephemeral HTTP server and closes it afterwards.
 */

const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

function waitFor(emitter, event, predicate = () => true, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, onEvent);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);
    const onEvent = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      emitter.off(event, onEvent);
      resolve(payload);
    };
    emitter.on(event, onEvent);
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(fixture, options = {}) {
  const httpServer = createServer(fixture.app);
  const io = new Server(httpServer, { serveClient: false });
  const realtime = createRealtime({
    io,
    store: fixture.store,
    tokens: fixture.tokens,
    credentials: fixture.credentials,
    config: fixture.config,
    clock: fixture.now,
    ...options,
  });
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${httpServer.address().port}`;
  const sockets = [];

  cleanups.push(async () => {
    for (const socket of sockets) socket.disconnect();
    realtime.close();
    await new Promise((resolve) => io.close(resolve));
  });

  return { url, sockets };
}

async function open(url, token, sockets = []) {
  const socket = clientIo(url, {
    auth: { token },
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
  });
  sockets.push(socket);
  const snapshot = waitFor(socket, "state:snapshot");
  await waitFor(socket, "connect");
  return { socket, snapshot: await snapshot };
}

async function rejection(url, token) {
  const socket = clientIo(url, {
    auth: { token },
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
  });
  try {
    return await waitFor(socket, "connect_error");
  } finally {
    socket.disconnect();
  }
}

function expiredAdminToken(fixture) {
  return jwt.sign(
    { role: "ADMIN", exp: Math.floor(Date.now() / 1000) - 60 },
    fixture.config.JWT_SECRET,
    { algorithm: "HS256" },
  );
}

describe("socket rooms and authentication", () => {
  it("sends a role snapshot and refuses an unauthenticated connection", async () => {
    const fixture = createFixture();
    const { url, sockets } = await start(fixture);

    const h1 = await open(url, fixture.tokens.issueHospitalToken("h1"), sockets);
    expect(h1.snapshot).toMatchObject({
      role: "HOSPITAL",
      seq: 0,
      hospital: { id: "h1" },
    });

    const admin = await open(url, fixture.tokens.issueAdminToken(), sockets);
    expect(admin.snapshot).toMatchObject({ role: "ADMIN", seq: 0 });

    const error = await rejection(url, null);
    expect(error.message).toBe("UNAUTHORIZED");
  });

  it("rejects an expired JWT with AUTH_EXPIRED", async () => {
    const fixture = createFixture();
    const { url } = await start(fixture);

    const error = await rejection(url, expiredAdminToken(fixture));
    expect(error.message).toBe("AUTH_EXPIRED");
  });

  it("rejects an ambulance token that is not on the issued list", async () => {
    const fixture = createFixture();
    const { url } = await start(fixture);

    const error = await rejection(url, fixture.tokens.issueAmbulanceToken("WB-99"));
    expect(error.message).toBe("UNAUTHORIZED");
  });

  it("keeps offers inside the hospital room that received them", async () => {
    const fixture = createFixture();
    const { url, sockets } = await start(fixture);
    const h1 = await open(url, fixture.tokens.issueHospitalToken("h1"), sockets);
    const h4 = await open(url, fixture.tokens.issueHospitalToken("h4"), sockets);

    const h4Offers = [];
    h4.socket.on("offer:new", (event) => h4Offers.push(event));

    const offerPromise = waitFor(h1.socket, "offer:new");
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    const offer = await offerPromise;

    expect(offer.request.id).toBe(id);
    expect(offer.request.offers.map((item) => item.hospitalId)).toEqual(["h1"]);

    await delay(120);
    expect(h4Offers).toHaveLength(0);
  });

  it("does not send hospital B the outcome of hospital A's accept", async () => {
    const fixture = createFixture();
    const { url, sockets } = await start(fixture);
    const h1 = await open(url, fixture.tokens.issueHospitalToken("h1"), sockets);
    const h2 = await open(url, fixture.tokens.issueHospitalToken("h2"), sockets);

    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;

    const h2Updates = [];
    h2.socket.on("request:updated", (event) => h2Updates.push(event));

    const cancelledPromise = waitFor(h2.socket, "offer:cancelled");
    const lockedPromise = waitFor(
      h1.socket,
      "request:updated",
      (event) => event.request?.state === "LOCKED",
    );

    await supertest(fixture.app)
      .post(`/api/hospital/offers/${id}/accept`)
      .set(fixture.asHospital("h1"))
      .expect(200);

    const cancelled = await cancelledPromise;
    expect(cancelled.requestId).toBe(id);
    await lockedPromise;

    await delay(120);
    expect(h2Updates).toHaveLength(0);
  });

  it("sends a pool update only to its hospital and to admin", async () => {
    const fixture = createFixture();
    const { url, sockets } = await start(fixture);
    const h1 = await open(url, fixture.tokens.issueHospitalToken("h1"), sockets);
    const h2 = await open(url, fixture.tokens.issueHospitalToken("h2"), sockets);
    const admin = await open(url, fixture.tokens.issueAdminToken(), sockets);

    const h2Pools = [];
    h2.socket.on("pool:updated", (event) => h2Pools.push(event));

    const h1PoolPromise = waitFor(h1.socket, "pool:updated");
    const adminPoolPromise = waitFor(admin.socket, "pool:updated");

    await supertest(fixture.app)
      .post("/api/hospital/pools/L3_VENT/verify")
      .set(fixture.asHospital("h1"))
      .expect(200);

    const h1Pool = await h1PoolPromise;
    expect(h1Pool).toMatchObject({ hospitalId: "h1", bedClass: "L3_VENT" });
    expect(h1Pool.pool.freshness).toBe("FRESH");
    expect((await adminPoolPromise).hospitalId).toBe("h1");

    await delay(120);
    expect(h2Pools).toHaveLength(0);
  });
});

describe("snapshot resync and live tracking", () => {
  it("sends a fresh snapshot only when the client seq is stale", async () => {
    const fixture = createFixture();
    const { url, sockets } = await start(fixture);
    const h1 = await open(url, fixture.tokens.issueHospitalToken("h1"), sockets);
    const initialSeq = h1.snapshot.seq;

    await fixture.createRequest("WB-01");
    const currentSeq = fixture.store.seq;
    expect(currentSeq).toBeGreaterThan(initialSeq);

    const stalePromise = waitFor(h1.socket, "state:snapshot");
    h1.socket.emit("resync", { sinceSeq: initialSeq });
    const fresh = await stalePromise;
    expect(fresh.seq).toBe(currentSeq);
    expect(fresh.offers.length).toBeGreaterThan(0);

    const inSyncPromise = waitFor(h1.socket, "state:in-sync");
    h1.socket.emit("resync", { sinceSeq: fixture.store.seq });
    expect((await inSyncPromise).seq).toBe(fixture.store.seq);
  });

  it("gives the ambulance its request room and live move events", async () => {
    const fixture = createFixture();
    const { url, sockets } = await start(fixture);
    const ambulance = await open(
      url,
      fixture.tokens.issueAmbulanceToken("WB-01"),
      sockets,
    );
    expect(ambulance.snapshot.request).toBeNull();

    const createdPromise = waitFor(
      ambulance.socket,
      "request:updated",
      (event) => event.request?.vehicleReg === "WB-01",
    );
    const created = await fixture.createRequest("WB-01");
    const id = created.body.request.id;
    expect((await createdPromise).request.id).toBe(id);

    fixture.advance(15_000);
    const movedPromise = waitFor(
      ambulance.socket,
      "ambulance:moved",
      (event) => event.requestId === id,
    );
    await supertest(fixture.app)
      .post(`/api/requests/${id}/ping`)
      .set(fixture.asAmbulance("WB-01"))
      .send({ lat: 0.001, lng: 0 })
      .expect(200);

    const moved = await movedPromise;
    expect(moved.vehicleReg).toBe("WB-01");
    expect(moved.lastPing.lat).toBeCloseTo(0.001, 4);
  });

  it("never leaks vitals or photos into admin payloads", async () => {
    const fixture = createFixture();
    const { url, sockets } = await start(fixture);
    const admin = await open(url, fixture.tokens.issueAdminToken(), sockets);

    const updatePromise = waitFor(
      admin.socket,
      "request:updated",
      (event) => event.request?.vehicleReg === "WB-01",
    );
    const auditPromise = waitFor(admin.socket, "audit:appended");

    const created = await fixture.createRequest("WB-01", {
      unverifiedVitals: { spo2: 88, bp: "90/60" },
    });
    const update = await updatePromise;
    expect(update.request.id).toBe(created.body.request.id);
    expect(update.request.unverifiedVitals).toBeNull();
    expect(update.request.photoRef).toBeNull();

    const audit = await auditPromise;
    expect(audit.event.seq).toBeGreaterThan(0);
    expect(audit.event).not.toHaveProperty("vitals");
  });
});

describe("session expiry", () => {
  it("emits auth:expired and disconnects when the session timer fires", async () => {
    const fixture = createFixture();
    const scheduled = [];
    const timers = {
      setTimeout(fn, delayMs) {
        const handle = { fn, delayMs, cleared: false };
        scheduled.push(handle);
        return handle;
      },
      clearTimeout(handle) {
        handle.cleared = true;
      },
    };

    const { url, sockets } = await start(fixture, { timers });
    const token = jwt.sign({ role: "ADMIN" }, fixture.config.JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: "60s",
    });
    const admin = await open(url, token, sockets);

    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].delayMs).toBeGreaterThan(0);

    const expiredPromise = waitFor(admin.socket, "auth:expired");
    const disconnectedPromise = waitFor(admin.socket, "disconnect");
    scheduled[0].fn();

    const expired = await expiredPromise;
    expect(expired.seq).toBe(fixture.store.seq);
    await disconnectedPromise;
  });
});
