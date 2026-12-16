import { DomainError } from "../domain/errors.js";
import { BED_CLASSES, assertPool, holdBed, admitHeld, releaseHold } from "../domain/pools.js";
import { STATE, isActive } from "../domain/state.js";
import { createEventLog, validateEventInput } from "./eventLog.js";

/**
 * In-memory store with a single-writer transaction queue (AGENT.md §8).
 *
 * All mutations go through `transact`. The callback works on drafts; the store
 * swaps the drafts in only if the callback succeeds, so a thrown error leaves
 * no partial state and appends no audit event.
 *
 * The honest limit for the README: this is easy in one process. With MongoDB
 * the lock has to become a conditional update and the race test rewritten.
 */

const BED_CLASS_SET = new Set(BED_CLASSES);
const STATE_SET = new Set(Object.values(STATE));

function invalid(message, code = "INVALID_HOSPITAL") {
  return new DomainError(code, message);
}

function validateHospital(hospital) {
  if (!hospital || typeof hospital !== "object" || typeof hospital.id !== "string") {
    throw invalid("Every hospital needs a string id");
  }
  if (!hospital.coordinates || !Number.isFinite(hospital.coordinates.lat) || !Number.isFinite(hospital.coordinates.lng)) {
    throw invalid(`Hospital ${hospital.id} needs finite coordinates`);
  }
  if (!hospital.pools || typeof hospital.pools !== "object") {
    throw invalid(`Hospital ${hospital.id} needs pools`);
  }
  for (const [bedClass, pool] of Object.entries(hospital.pools)) {
    if (!BED_CLASS_SET.has(bedClass)) {
      throw invalid(`Hospital ${hospital.id} has an unknown pool class "${bedClass}"`);
    }
    if (pool.bedClass !== bedClass) {
      throw invalid(`Pool ${hospital.id}/${bedClass} is labelled "${pool.bedClass}"`);
    }
    assertPool(pool);
  }
  return hospital;
}

function validateRequest(request) {
  if (!request || typeof request !== "object") {
    throw invalid("A request must be an object", "INVALID_REQUEST");
  }
  if (typeof request.id !== "string" || request.id === "") {
    throw invalid("A request needs an id", "INVALID_REQUEST");
  }
  if (typeof request.vehicleReg !== "string" || request.vehicleReg === "") {
    throw invalid("A request needs a vehicleReg", "INVALID_REQUEST");
  }
  if (!STATE_SET.has(request.state)) {
    throw invalid(`Unknown request state "${request.state}"`, "INVALID_REQUEST");
  }
  if (!BED_CLASS_SET.has(request.bedClass)) {
    throw invalid(`Unknown bedClass "${request.bedClass}"`, "INVALID_REQUEST");
  }
  return request;
}

export function createMemoryStore({
  hospitals = [],
  eventLog = null,
  clock = Date.now,
} = {}) {
  let hospitalsById = new Map();
  for (const hospital of hospitals) {
    validateHospital(hospital);
    if (hospitalsById.has(hospital.id)) {
      throw invalid(`Duplicate hospital id "${hospital.id}"`);
    }
    hospitalsById.set(hospital.id, structuredClone(hospital));
  }

  let requests = new Map();
  let activeByVehicle = new Map();
  /**
   * One-time nurse action tokens that have already been spent (AGENT.md §13).
   * Spending and the bed change commit together, so a retried request cannot
   * consume a token without applying its effect.
   */
  let consumedActions = new Set();
  const audit = eventLog ?? createEventLog({ clock });

  /**
   * Live-view listeners. Called after a transaction has committed, with the
   * audit events and changed ids, so realtime code never has to poll (AGENT.md
   * §12). A listener failure is swallowed: the state is already committed and a
   * broken socket must not fail the HTTP action that caused it.
   */
  const listeners = new Set();

  /* ------------------------------------------------------------------------
     The queue. `tail` never rejects, so one failed transaction cannot block
     the next one.
     ---------------------------------------------------------------------- */
  let tail = Promise.resolve();

  function transact(fn) {
    if (typeof fn !== "function") {
      return Promise.reject(new DomainError("INVALID_INPUT", "transact needs a function"));
    }
    const run = tail.then(() => runTransaction(fn));
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function runTransaction(fn) {
    /** hospitalId -> bedClass -> pool */
    const draftPools = new Map();
    const draftRequests = new Map();
    const draftAudit = [];
    const draftActions = new Set();
    /**
     * Non-audited changes still need a reason for live views (a GPS ping is not
     * a photo upload). Routes can add a note such as "PING" without touching the
     * audit chain.
     */
    const notes = new Set();

    const hospitalById = (id) => {
      const hospital = hospitalsById.get(id);
      if (!hospital) {
        throw invalid(`Unknown hospital "${id}"`, "UNKNOWN_HOSPITAL");
      }
      return hospital;
    };

    const draftPool = (hospitalId, bedClass) => {
      return draftPools.get(hospitalId)?.get(bedClass) ?? null;
    };

    const readPool = (hospitalId, bedClass) => {
      const draft = draftPool(hospitalId, bedClass);
      if (draft) return draft;
      const hospital = hospitalById(hospitalId);
      const pool = hospital.pools[bedClass];
      if (!pool) {
        throw invalid(
          `Hospital ${hospitalId} has no ${bedClass} pool`,
          "UNKNOWN_POOL",
        );
      }
      return pool;
    };

    const readRequest = (id) => {
      const draft = draftRequests.get(id);
      if (draft) return draft;
      return requests.get(id) ?? null;
    };

    const saveRequest = (request) => {
      validateRequest(request);
      if (isActive(request.state)) {
        const conflict = [...requests.values(), ...draftRequests.values()].find(
          (candidate) =>
            candidate.id !== request.id &&
            candidate.vehicleReg === request.vehicleReg &&
            isActive(candidate.state),
        );
        if (conflict) {
          throw invalid(
            `Vehicle ${request.vehicleReg} already has active request ${conflict.id}`,
            "ACTIVE_REQUEST_EXISTS",
          );
        }
      }
      draftRequests.set(request.id, structuredClone(request));
      return request;
    };

    const setPool = (hospitalId, bedClass, pool) => {
      hospitalById(hospitalId);
      if (!BED_CLASS_SET.has(bedClass)) {
        throw invalid(`Unknown bedClass "${bedClass}"`, "INVALID_POOL");
      }
      if (pool.bedClass !== bedClass) {
        throw invalid(
          `Pool ${hospitalId}/${bedClass} is labelled "${pool.bedClass}"`,
          "INVALID_POOL",
        );
      }
      assertPool(pool);
      if (!draftPools.has(hospitalId)) draftPools.set(hospitalId, new Map());
      draftPools.get(hospitalId).set(bedClass, pool);
      return pool;
    };

    const updatePool = (hospitalId, bedClass, updater) => {
      const next = updater(readPool(hospitalId, bedClass));
      return setPool(hospitalId, bedClass, next);
    };

    /**
     * Applies the effects a domain transition returned. Notifications
     * (DESTINATION_CHANGING, ER_FULL) are ignored here; sockets use them later.
     */
    const applyEffects = (effects = []) => {
      const applied = [];
      for (const effect of effects) {
        if (effect.type === "LOCK_BED") {
          applied.push(updatePool(effect.hospitalId, effect.bedClass, holdBed));
        } else if (effect.type === "RELEASE_BED") {
          applied.push(updatePool(effect.hospitalId, effect.bedClass, releaseHold));
        } else if (effect.type === "OCCUPY_BED") {
          applied.push(updatePool(effect.hospitalId, effect.bedClass, admitHeld));
        }
      }
      return applied;
    };

    const tx = {
      now: () => clock(),

      hospital: (id) => {
        const hospital = hospitalById(id);
        const pools = {};
        for (const [bedClass, pool] of Object.entries(hospital.pools)) {
          pools[bedClass] = draftPool(id, bedClass) ?? structuredClone(pool);
        }
        return { ...structuredClone(hospital), pools };
      },

      hospitals: () =>
        [...hospitalsById.keys()].map((id) => tx.hospital(id)),

      pool: (hospitalId, bedClass) => structuredClone(readPool(hospitalId, bedClass)),
      setPool,
      updatePool,
      applyEffects,

      request: (id) => {
        const request = readRequest(id);
        return request ? structuredClone(request) : null;
      },

      requests: () => {
        const merged = new Map(requests);
        for (const [id, draft] of draftRequests) merged.set(id, draft);
        return [...merged.values()].map((request) => structuredClone(request));
      },

      activeRequestFor: (vehicleReg) => {
        const merged = new Map(requests);
        for (const [id, draft] of draftRequests) merged.set(id, draft);
        for (const request of merged.values()) {
          if (request.vehicleReg === vehicleReg && isActive(request.state)) {
            return structuredClone(request);
          }
        }
        return null;
      },

      /** Any request ever created with this key, final or not (idempotent create). */
      requestByIdempotencyKey: (vehicleReg, idempotencyKey) => {
        if (!idempotencyKey) return null;
        const merged = new Map(requests);
        for (const [id, draft] of draftRequests) merged.set(id, draft);
        for (const request of merged.values()) {
          if (
            request.vehicleReg === vehicleReg &&
            request.idempotencyKey === idempotencyKey
          ) {
            return structuredClone(request);
          }
        }
        return null;
      },

      saveRequest,

      /** Marks this transaction so live views can tell a ping from other edits. */
      note: (value) => {
        if (typeof value === "string" && value.trim() !== "") {
          notes.add(value.trim());
        }
        return value;
      },

      /**
       * Spends a one-time action token inside the transaction. A replay inside
       * the same draft is rejected, and the token is only marked spent if the
       * whole transaction commits.
       */
      consumeAction: (jti) => {
        if (typeof jti !== "string" || jti.trim() === "") {
          throw invalid("A one-time action needs a jti", "INVALID_INPUT");
        }
        if (consumedActions.has(jti) || draftActions.has(jti)) {
          throw invalid(
            "This one-time action token was already used",
            "ACTION_ALREADY_CONSUMED",
          );
        }
        draftActions.add(jti);
        return true;
      },

      audit: (event) => {
        draftAudit.push(event);
      },
    };

    const result = await fn(tx);

    // Validate every audit input before touching committed state.
    const preparedAudit = draftAudit.map(validateEventInput);

    const nextHospitals = new Map(hospitalsById);
    for (const [hospitalId, pools] of draftPools) {
      const hospital = nextHospitals.get(hospitalId);
      const nextPools = { ...hospital.pools };
      for (const [bedClass, pool] of pools) nextPools[bedClass] = pool;
      nextHospitals.set(hospitalId, { ...hospital, pools: nextPools });
    }

    const nextRequests = new Map(requests);
    const nextActive = new Map(activeByVehicle);
    for (const request of draftRequests.values()) {
      nextRequests.set(request.id, request);
      if (isActive(request.state)) {
        nextActive.set(request.vehicleReg, request.id);
      } else if (nextActive.get(request.vehicleReg) === request.id) {
        nextActive.delete(request.vehicleReg);
      }
    }

    // Commit: reference swaps only, so nothing can fail half-way.
    hospitalsById = nextHospitals;
    requests = nextRequests;
    activeByVehicle = nextActive;
    for (const jti of draftActions) consumedActions.add(jti);
    const committedEvents = [];
    for (const event of preparedAudit) committedEvents.push(audit.append(event));

    if (
      committedEvents.length > 0 ||
      draftRequests.size > 0 ||
      draftPools.size > 0
    ) {
      const changedPools = [];
      for (const [hospitalId, pools] of draftPools) {
        for (const bedClass of pools.keys()) {
          changedPools.push({ hospitalId, bedClass });
        }
      }
      const change = {
        seq: audit.lastSeq,
        events: committedEvents,
        requestIds: [...draftRequests.keys()],
        pools: changedPools,
        notes: [...notes],
      };
      for (const listener of listeners) {
        try {
          listener(change);
        } catch {
          /* A live view must never fail a committed transaction. */
        }
      }
    }

    return result;
  }

  /* ------------------------------------------------------------------------
     Read API, always outside the queue and always a copy.
     ---------------------------------------------------------------------- */

  /**
   * Replaces the whole world: hospitals, requests, spent nurse actions and
   * the audit chain. Only the simulator's story reset (§17.2) and boot-time
   * seeding use this; live traffic must go through `transact`. The swap is
   * synchronous because a story reset is an operator action taken while the
   * stage is paused, never concurrent with presenter traffic.
   */
  function resetHospitals(newHospitals = []) {
    const next = new Map();
    for (const hospital of newHospitals) {
      validateHospital(hospital);
      if (next.has(hospital.id)) {
        throw invalid(`Duplicate hospital id "${hospital.id}"`);
      }
      next.set(hospital.id, structuredClone(hospital));
    }
    hospitalsById = next;
    requests = new Map();
    activeByVehicle = new Map();
    consumedActions = new Set();
    audit.reset?.();
  }

  return {
    transact,
    audit,
    resetHospitals,

    /** Registers a post-commit listener. Returns an unsubscribe function. */
    subscribe: (listener) => {
      if (typeof listener !== "function") {
        throw new DomainError("INVALID_INPUT", "subscribe needs a function");
      }
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    get seq() {
      return audit.lastSeq;
    },

    hospitals: () => [...hospitalsById.values()].map((hospital) => structuredClone(hospital)),

    hospital: (id) => {
      const hospital = hospitalsById.get(id);
      return hospital ? structuredClone(hospital) : null;
    },

    pool: (hospitalId, bedClass) => {
      const hospital = hospitalsById.get(hospitalId);
      const pool = hospital?.pools?.[bedClass];
      return pool ? structuredClone(pool) : null;
    },

    requests: () => [...requests.values()].map((request) => structuredClone(request)),

    request: (id) => {
      const request = requests.get(id);
      return request ? structuredClone(request) : null;
    },

    activeRequestFor: (vehicleReg) => {
      const id = activeByVehicle.get(vehicleReg);
      if (!id) return null;
      const request = requests.get(id);
      return request ? structuredClone(request) : null;
    },

    requestByIdempotencyKey: (vehicleReg, idempotencyKey) => {
      if (!idempotencyKey) return null;
      for (const request of requests.values()) {
        if (
          request.vehicleReg === vehicleReg &&
          request.idempotencyKey === idempotencyKey
        ) {
          return structuredClone(request);
        }
      }
      return null;
    },

    /** True once a nurse action token has been spent (AGENT.md §13). */
    hasConsumedAction: (jti) => consumedActions.has(jti),

    /**
     * PRE_ACCEPTED counts per hospital for one bed class — the soft holds that
     * ranking uses (AGENT.md §5.1). Derived on every call, never stored.
     */
    softHolds: (bedClass) => {
      const counts = {};
      for (const request of requests.values()) {
        if (
          request.state === STATE.PRE_ACCEPTED &&
          request.bedClass === bedClass &&
          request.acceptedHospitalId
        ) {
          counts[request.acceptedHospitalId] =
            (counts[request.acceptedHospitalId] ?? 0) + 1;
        }
      }
      return counts;
    },

    snapshot: () => ({
      seq: audit.lastSeq,
      time: clock(),
      hospitals: [...hospitalsById.values()].map((hospital) => structuredClone(hospital)),
      requests: [...requests.values()].map((request) => structuredClone(request)),
    }),
  };
}
