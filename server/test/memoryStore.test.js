import { describe, expect, it } from "vitest";

import { freeBed, makePool, vacantOf } from "../src/domain/pools.js";
import {
  createRequest,
  lockBed,
  lockFailed,
  STATE,
} from "../src/domain/state.js";
import { createMemoryStore } from "../src/store/memoryStore.js";
import { NOW } from "./helpers/domain.js";

const CLOCK = () => NOW;

function hospitalWith({ capacity = 2, occupied = 0, locked = 0, id = "h1" } = {}) {
  return {
    id,
    name: `Hospital ${id}`,
    capabilities: ["NEURO_CT"],
    coordinates: { lat: 0, lng: 0 },
    pools: {
      L2_ICU: makePool({
        bedClass: "L2_ICU",
        capacity,
        occupied,
        locked,
        verifiedAt: NOW,
        verifiedBy: "NODAL",
      }),
    },
  };
}

function requestFor(index, overrides = {}) {
  const request = createRequest({
    id: `r${index}`,
    vehicleReg: `WB-0${index}`,
    bedClass: "L2_ICU",
    now: NOW,
  });
  return {
    ...request,
    state: STATE.PRE_ACCEPTED,
    acceptedHospitalId: "h1",
    etaMin: 10,
    ...overrides,
  };
}

const newStore = (options = {}) =>
  createMemoryStore({ hospitals: [hospitalWith()], clock: CLOCK, ...options });

describe("post-commit listeners", () => {
  it("reports the seq, audit events and changed ids after a commit", async () => {
    const store = newStore();
    const changes = [];
    store.subscribe((change) => changes.push(change));

    await store.transact((tx) => {
      tx.saveRequest(requestFor(1));
      tx.updatePool("h1", "L2_ICU", (pool) => ({ ...pool, locked: pool.locked + 1 }));
      tx.audit({
        type: "REQUEST",
        reasonCode: "LOCK",
        requestId: "r1",
        hospitalId: "h1",
        toState: STATE.PRE_ACCEPTED,
        bedClass: "L2_ICU",
      });
    });

    expect(changes).toHaveLength(1);
    expect(changes[0].seq).toBe(1);
    expect(changes[0].requestIds).toEqual(["r1"]);
    expect(changes[0].pools).toEqual([{ hospitalId: "h1", bedClass: "L2_ICU" }]);
    expect(changes[0].events).toHaveLength(1);
    expect(changes[0].events[0]).toMatchObject({ seq: 1, reasonCode: "LOCK" });
  });

  it("notifies for a non-audited change such as a GPS ping", async () => {
    const store = newStore();
    const changes = [];
    store.subscribe((change) => changes.push(change));

    await store.transact((tx) => tx.saveRequest(requestFor(1)));

    expect(changes).toHaveLength(1);
    expect(changes[0].events).toEqual([]);
    expect(changes[0].requestIds).toEqual(["r1"]);
    expect(changes[0].notes).toEqual([]);
  });

  it("carries a route note without adding an audit event", async () => {
    const store = newStore();
    const changes = [];
    store.subscribe((change) => changes.push(change));

    await store.transact((tx) => {
      tx.saveRequest(requestFor(1));
      tx.note("PING");
    });

    expect(changes[0].events).toEqual([]);
    expect(changes[0].notes).toEqual(["PING"]);
    expect(store.seq).toBe(0);
  });

  it("unsubscribes cleanly and survives a throwing listener", async () => {
    const store = newStore();
    let seen = 0;
    store.subscribe(() => {
      throw new Error("live view failed");
    });
    const unsubscribe = store.subscribe(() => {
      seen += 1;
    });

    await expect(
      store.transact((tx) => tx.saveRequest(requestFor(1))),
    ).resolves.toBeTruthy();
    expect(seen).toBe(1);

    expect(unsubscribe()).toBe(true);
    await store.transact((tx) => tx.saveRequest(requestFor(2)));
    expect(seen).toBe(1);
  });

  it("rejects a listener that is not a function", () => {
    const store = newStore();
    expect(() => store.subscribe("not a function")).toThrowError(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
  });
});

describe("the transaction queue", () => {
  it("runs one transaction at a time", async () => {
    const store = newStore();
    const order = [];
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });

    const first = store.transact(async () => {
      order.push("a:start");
      await gate;
      order.push("a:end");
      return 1;
    });
    const second = store.transact(() => {
      order.push("b:start");
      return 2;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(["a:start"]);

    release();
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    expect(order).toEqual(["a:start", "a:end", "b:start"]);
  });

  it("keeps the queue alive after a failed transaction", async () => {
    const store = newStore();
    await expect(
      store.transact(() => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(store.transact(() => "next")).resolves.toBe("next");
  });

  it("rejects a non-function", async () => {
    const store = newStore();
    await expect(store.transact(null)).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});

describe("atomic commits and rollback", () => {
  it("rolls the pool back when the transaction throws", async () => {
    const store = newStore({ hospitals: [hospitalWith({ capacity: 4, occupied: 2 })] });
    const before = store.pool("h1", "L2_ICU");

    await expect(
      store.transact((tx) => {
        tx.updatePool("h1", "L2_ICU", (pool) => freeBed(pool, { at: NOW }));
        expect(tx.pool("h1", "L2_ICU").occupied).toBe(1);
        throw new Error("later failure");
      }),
    ).rejects.toThrow("later failure");

    expect(store.pool("h1", "L2_ICU")).toEqual(before);
    expect(store.seq).toBe(0);
  });

  it("rolls the request back when the audit input is rejected", async () => {
    const store = newStore();

    await expect(
      store.transact((tx) => {
        tx.saveRequest(requestFor(1));
        tx.audit({
          type: "REQUEST",
          reasonCode: "LOCK",
          requestId: "r1",
          notes: "patient name: impossible",
        });
      }),
    ).rejects.toMatchObject({ code: "AUDIT_FIELD_REJECTED" });

    expect(store.request("r1")).toBeNull();
    expect(store.seq).toBe(0);
  });

  it("commits pools and requests together", async () => {
    const store = newStore({ hospitals: [hospitalWith({ capacity: 4 })] });

    await store.transact((tx) => {
      tx.applyEffects([
        { type: "LOCK_BED", hospitalId: "h1", bedClass: "L2_ICU" },
      ]);
      tx.saveRequest(requestFor(1, { state: STATE.LOCKED, lockExpiresAt: NOW + 60_000 }));
      tx.audit({
        type: "REQUEST",
        reasonCode: "LOCK",
        requestId: "r1",
        hospitalId: "h1",
        fromState: "PRE_ACCEPTED",
        toState: "LOCKED",
        bedClass: "L2_ICU",
      });
    });

    expect(store.pool("h1", "L2_ICU").locked).toBe(1);
    expect(store.request("r1").state).toBe(STATE.LOCKED);
    expect(store.seq).toBe(1);
  });
});

describe("the four-way race on the last bed", () => {
  it("locks exactly one of four ambulances and reroutes the other three", async () => {
    const store = newStore({ hospitals: [hospitalWith({ capacity: 1 })] });

    await store.transact((tx) => {
      for (const index of [1, 2, 3, 4]) tx.saveRequest(requestFor(index));
    });

    async function attempt(index) {
      const id = `r${index}`;
      try {
        return await store.transact((tx) => {
          const result = lockBed(tx.request(id), { now: NOW });
          tx.applyEffects(result.effects); // throws NO_VACANCY when the bed is gone
          tx.saveRequest(result.request);
          tx.audit({
            type: "REQUEST",
            reasonCode: "LOCK",
            requestId: id,
            hospitalId: "h1",
            fromState: "PRE_ACCEPTED",
            toState: "LOCKED",
            bedClass: "L2_ICU",
          });
          return "LOCKED";
        });
      } catch (error) {
        if (error.code !== "NO_VACANCY") throw error;
        return store.transact((tx) => {
          const failed = lockFailed(tx.request(id), { hospitalId: "h1", now: NOW });
          tx.saveRequest(failed.request);
          tx.audit({
            type: "REQUEST",
            reasonCode: "LOCK_FAILED",
            requestId: id,
            hospitalId: "h1",
            fromState: "PRE_ACCEPTED",
            toState: "OFFERED",
            bedClass: "L2_ICU",
          });
          return "REROUTED";
        });
      }
    }

    const outcomes = await Promise.all([1, 2, 3, 4].map((index) => attempt(index)));

    expect(outcomes.filter((outcome) => outcome === "LOCKED")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === "REROUTED")).toHaveLength(3);

    const pool = store.pool("h1", "L2_ICU");
    expect(pool.locked).toBe(1);
    expect(vacantOf(pool)).toBe(0);

    const requests = store.requests();
    expect(requests.filter((request) => request.state === STATE.LOCKED)).toHaveLength(1);
    const rerouted = requests.filter((request) => request.state === STATE.OFFERED);
    expect(rerouted).toHaveLength(3);
    for (const request of rerouted) {
      expect(request.excludedHospitalIds).toContain("h1");
    }

    expect(store.audit.verify()).toMatchObject({ ok: true, count: 4 });
  });
});

describe("request index rules", () => {
  it("allows only one active request per vehicle", async () => {
    const store = newStore();
    await store.transact((tx) => tx.saveRequest(requestFor(1, { state: STATE.OFFERED })));

    await expect(
      store.transact((tx) =>
        tx.saveRequest(requestFor(2, { state: STATE.OFFERED, vehicleReg: "WB-01" })),
      ),
    ).rejects.toMatchObject({ code: "ACTIVE_REQUEST_EXISTS" });
  });

  it("frees the vehicle when the request becomes final", async () => {
    const store = newStore();
    await store.transact((tx) => tx.saveRequest(requestFor(1)));
    expect(store.activeRequestFor("WB-01").id).toBe("r1");

    await store.transact((tx) =>
      tx.saveRequest({ ...requestFor(1), state: STATE.CANCELLED }),
    );
    expect(store.activeRequestFor("WB-01")).toBeNull();
  });

  it("sees its own uncommitted drafts inside the same transaction", async () => {
    const store = newStore();

    const seen = await store.transact((tx) => {
      tx.saveRequest(requestFor(1));
      return {
        one: tx.request("r1")?.id ?? null,
        active: tx.activeRequestFor("WB-01")?.id ?? null,
        listed: tx.requests().map((request) => request.id),
      };
    });

    expect(seen).toEqual({ one: "r1", active: "r1", listed: ["r1"] });
    expect(store.request("r1")).not.toBeNull();
  });

  it("does not report a request cancelled in the same transaction as active", async () => {
    const store = newStore();
    const active = await store.transact((tx) => {
      tx.saveRequest({ ...requestFor(1), state: STATE.CANCELLED });
      return tx.activeRequestFor("WB-01");
    });
    expect(active).toBeNull();
  });
});

describe("derived soft holds", () => {
  it("counts PRE_ACCEPTED requests per hospital and bed class", async () => {
    const store = newStore({
      hospitals: [hospitalWith(), hospitalWith({ id: "h2" })],
    });

    await store.transact((tx) => {
      tx.saveRequest(requestFor(1));
      tx.saveRequest(requestFor(2, { acceptedHospitalId: "h1" }));
      tx.saveRequest(requestFor(3, { acceptedHospitalId: "h2" }));
      tx.saveRequest(
        requestFor(4, { state: STATE.OFFERED, acceptedHospitalId: null }),
      );
      tx.saveRequest(requestFor(5, { bedClass: "L3_VENT", acceptedHospitalId: "h2" }));
    });

    expect(store.softHolds("L2_ICU")).toEqual({ h1: 2, h2: 1 });
    expect(store.softHolds("L3_VENT")).toEqual({ h2: 1 });
  });
});

describe("snapshots and reads", () => {
  it("never leaks a mutable reference", async () => {
    const store = newStore();
    await store.transact((tx) => tx.saveRequest(requestFor(1)));

    const snapshot = store.snapshot();
    snapshot.hospitals[0].pools.L2_ICU.capacity = 99;
    snapshot.requests[0].state = STATE.CANCELLED;

    expect(store.pool("h1", "L2_ICU").capacity).toBe(2);
    expect(store.request("r1").state).toBe(STATE.PRE_ACCEPTED);
  });

  it("reports its seq and time in the snapshot", async () => {
    const store = newStore();
    await store.transact((tx) => {
      tx.saveRequest(requestFor(1));
      tx.audit({
        type: "REQUEST",
        reasonCode: "OFFER_ACCEPTED",
        requestId: "r1",
        toState: "PRE_ACCEPTED",
      });
    });

    const snapshot = store.snapshot();
    expect(snapshot.seq).toBe(1);
    expect(snapshot.time).toBe(NOW);
    expect(store.hospital("missing")).toBeNull();
    expect(store.pool("h1", "L3_VENT")).toBeNull();
  });
});

describe("effect application", () => {
  it("applies LOCK, RELEASE and OCCUPY through the pool rules", async () => {
    const store = newStore({ hospitals: [hospitalWith({ capacity: 2 })] });

    await store.transact((tx) =>
      tx.applyEffects([{ type: "LOCK_BED", hospitalId: "h1", bedClass: "L2_ICU" }]),
    );
    expect(store.pool("h1", "L2_ICU").locked).toBe(1);

    await store.transact((tx) =>
      tx.applyEffects([{ type: "OCCUPY_BED", hospitalId: "h1", bedClass: "L2_ICU" }]),
    );
    expect(store.pool("h1", "L2_ICU")).toMatchObject({ locked: 0, occupied: 1 });

    await store.transact((tx) =>
      tx.applyEffects([{ type: "LOCK_BED", hospitalId: "h1", bedClass: "L2_ICU" }]),
    );
    await store.transact((tx) =>
      tx.applyEffects([{ type: "RELEASE_BED", hospitalId: "h1", bedClass: "L2_ICU" }]),
    );
    expect(store.pool("h1", "L2_ICU").locked).toBe(0);
  });

  it("refuses to over-lock a full pool", async () => {
    const store = newStore({ hospitals: [hospitalWith({ capacity: 1, occupied: 1 })] });
    await expect(
      store.transact((tx) =>
        tx.applyEffects([{ type: "LOCK_BED", hospitalId: "h1", bedClass: "L2_ICU" }]),
      ),
    ).rejects.toMatchObject({ code: "NO_VACANCY" });
  });
});

describe("hospital validation", () => {
  it("refuses duplicate ids", () => {
    expect(() =>
      createMemoryStore({
        hospitals: [hospitalWith(), hospitalWith()],
        clock: CLOCK,
      }),
    ).toThrowError(/Duplicate hospital id/);
  });

  it("refuses a pool labelled with the wrong class", () => {
    const hospital = hospitalWith();
    hospital.pools.L2_ICU = { ...hospital.pools.L2_ICU, bedClass: "L3_VENT" };
    expect(() => createMemoryStore({ hospitals: [hospital], clock: CLOCK })).toThrowError(
      /labelled/,
    );
  });
});

describe("one-time nurse actions", () => {
  it("spends a token on commit and refuses the replay", async () => {
    const store = newStore();
    await store.transact((tx) => tx.consumeAction("jti-1"));
    expect(store.hasConsumedAction("jti-1")).toBe(true);

    await expect(store.transact((tx) => tx.consumeAction("jti-1"))).rejects.toMatchObject({
      code: "ACTION_ALREADY_CONSUMED",
    });
  });

  it("does not spend a token when the transaction fails", async () => {
    const store = newStore();
    await expect(
      store.transact((tx) => {
        tx.consumeAction("jti-2");
        throw new Error("something else went wrong");
      }),
    ).rejects.toThrow("something else went wrong");

    expect(store.hasConsumedAction("jti-2")).toBe(false);
    await store.transact((tx) => tx.consumeAction("jti-2"));
    expect(store.hasConsumedAction("jti-2")).toBe(true);
  });

  it("lets exactly one of two concurrent spends win", async () => {
    const store = newStore();
    const results = await Promise.allSettled([
      store.transact((tx) => tx.consumeAction("jti-3")),
      store.transact((tx) => tx.consumeAction("jti-3")),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected").reason.code).toBe(
      "ACTION_ALREADY_CONSUMED",
    );
  });

  it("requires a non-empty jti", async () => {
    const store = newStore();
    await expect(store.transact((tx) => tx.consumeAction(""))).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});
