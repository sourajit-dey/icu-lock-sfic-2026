import { config as defaultConfig } from "../config.js";
import { STATE, expireOffer, release } from "../domain/state.js";
import { templates } from "./notifier.js";
import { offerNextCandidates, rankRequest } from "./offering.js";

/**
 * The timer half of the system (AGENT.md §9).
 *
 * Two jobs, both driven by an injectable clock so tests advance time instantly:
 *   1. An unanswered OFFER older than ACK_SLA_SEC is expired and the next ranked
 *      hospital is offered in the same transaction.
 *   2. A LOCKED bed is watched for GPS silence, a sustained move away from the
 *      destination, and the lock lifetime. Silence alone never frees a bed.
 *
 * Every decision is re-checked inside its own `store.transact`, so a tick that
 * was computed from an older snapshot cannot act on a request that changed in
 * the meantime.
 */
export function createWatchdog({
  store,
  config = defaultConfig,
  clock = Date.now,
  notifier = null,
  logger = null,
} = {}) {
  if (!store || typeof store.transact !== "function") {
    throw new Error("createWatchdog needs a store");
  }

  let timer = null;
  let running = false;

  async function expireOffers(requestId, now) {
    return store.transact((tx) => {
      let request = tx.request(requestId);
      if (!request || request.state !== STATE.OFFERED) return null;

      const overdue = request.offers.filter(
        (offer) => offer.status === "PENDING" && offer.deadlineAt <= now,
      );
      if (overdue.length === 0) return null;

      let working = request;
      const expiredIds = [];
      const escalatedIds = [];

      // Close each unanswered offer. A replacement is escalated before the old
      // offer is marked EXPIRED, so the board is never empty between ticks.
      for (const offer of overdue) {
        const ranked = rankRequest({
          request: working,
          hospitals: tx.hospitals(),
          requests: tx.requests(),
          now,
          config,
        });
        const refill = offerNextCandidates(working, ranked.candidates, now, {
          limit: 1,
          config,
          giveUpWhenEmpty: false,
        });
        working = refill.request;
        escalatedIds.push(...refill.escalatedIds);

        const expired = expireOffer(working, {
          hospitalId: offer.hospitalId,
          now,
        });
        if (!expired.changed) continue;
        working = expired.request;
        expiredIds.push(offer.hospitalId);

        tx.audit({
          type: "OFFER",
          reasonCode: "OFFER_EXPIRED",
          requestId: request.id,
          hospitalId: offer.hospitalId,
          fromState: STATE.OFFERED,
          toState: working.state,
          bedClass: request.bedClass,
        });
      }

      tx.saveRequest(working);
      for (const hospitalId of escalatedIds) {
        tx.audit({
          type: "OFFER",
          reasonCode: "OFFER_SENT",
          requestId: request.id,
          hospitalId,
          bedClass: request.bedClass,
        });
      }
      if (working.state === STATE.REJECTED_ALL) {
        tx.audit({
          type: "REQUEST",
          reasonCode: "REJECTED_ALL",
          requestId: request.id,
          toState: STATE.REJECTED_ALL,
          bedClass: request.bedClass,
        });
      }

      return {
        kind: "offers-expired",
        requestId: request.id,
        expiredIds,
        escalatedIds,
      };
    });
  }

  async function watchLocked(requestId, now) {
    const outcome = await store.transact((tx) => {
      const request = tx.request(requestId);
      if (!request || request.state !== STATE.LOCKED) return null;

      const hospitalId = request.acceptedHospitalId;
      const lastContactAt = request.lastPing?.ts ?? request.updatedAt;
      const silentMs = now - lastContactAt;
      const etaMin = request.etaMin;

      const silenceRelease =
        silentMs >= config.RELEASE_MIN * 60_000 &&
        Number.isFinite(etaMin) &&
        etaMin > config.ETA_CLOSE_MIN &&
        !request.keepLockConfirmed &&
        !request.anomalyFlag;

      if (silenceRelease) {
        const result = release(request, { reason: STATE.EXPIRED, now });
        if (!result.changed) return null;
        tx.applyEffects(result.effects);
        tx.saveRequest(result.request);
        tx.audit({
          type: "WATCHDOG",
          reasonCode: "AUTO_RELEASE",
          requestId: request.id,
          hospitalId,
          fromState: STATE.LOCKED,
          toState: STATE.EXPIRED,
          bedClass: request.bedClass,
        });
        return {
          kind: "auto-release",
          requestId: request.id,
          hospitalId,
          vehicleReg: request.vehicleReg,
        };
      }

      // The lock lifetime is ETA + buffer. A bed at 20 minutes or less stays
      // with the hospital, which is the one rule that must never regress
      // (AGENT.md §9, §22 problem 6). Keep lock also protects the bed.
      const expiryRelease =
        Number.isFinite(request.lockExpiresAt) &&
        request.lockExpiresAt <= now &&
        !request.keepLockConfirmed &&
        !request.anomalyFlag &&
        (request.simulateExpiry === true ||
          !(Number.isFinite(etaMin) && etaMin <= config.ETA_CLOSE_MIN));

      if (expiryRelease) {
        const result = release(request, { reason: STATE.EXPIRED, now });
        if (!result.changed) return null;
        tx.applyEffects(result.effects);
        tx.saveRequest(result.request);
        tx.audit({
          type: "WATCHDOG",
          reasonCode: "LOCK_EXPIRED",
          requestId: request.id,
          hospitalId,
          fromState: STATE.LOCKED,
          toState: STATE.EXPIRED,
          bedClass: request.bedClass,
        });
        return {
          kind: "lock-expired",
          requestId: request.id,
          hospitalId,
          vehicleReg: request.vehicleReg,
        };
      }

      const prompts = [];
      let next = request;

      if (silentMs >= config.SILENT_MIN * 60_000 && !request.silentPromptAt) {
        next = { ...next, silentPromptAt: now };
        prompts.push("SILENT");
      }

      if (
        Number.isFinite(request.divertSince) &&
        now - request.divertSince >= config.DIVERT_MIN * 60_000 &&
        !request.divertPromptAt
      ) {
        next = { ...next, divertPromptAt: now };
        prompts.push("DIVERT");
      }

      if (prompts.length === 0) return null;

      tx.saveRequest({ ...next, updatedAt: now });
      for (const prompt of prompts) {
        tx.audit({
          type: "WATCHDOG",
          reasonCode: prompt === "SILENT" ? "SILENT_PROMPT" : "DIVERT_PROMPT",
          requestId: request.id,
          hospitalId,
          fromState: STATE.LOCKED,
          toState: STATE.LOCKED,
          bedClass: request.bedClass,
        });
      }
      return {
        kind: "prompt",
        requestId: request.id,
        hospitalId,
        prompts,
        vehicleReg: request.vehicleReg,
      };
    });

    if (outcome && notifier) {
      if (outcome.kind === "prompt") {
        for (const prompt of outcome.prompts) {
          notifier.sendMockSms({
            to: outcome.vehicleReg,
            text:
              prompt === "SILENT"
                ? templates.silentPrompt
                : templates.divertPrompt,
          });
        }
      } else if (outcome.kind === "auto-release") {
        notifier.sendMockSms({
          to: outcome.vehicleReg,
          text: templates.autoRelease,
        });
      } else if (outcome.kind === "lock-expired") {
        notifier.sendMockSms({
          to: outcome.vehicleReg,
          text: templates.lockExpired,
        });
      }
    }

    return outcome;
  }

  /** One pass over every live request. Tests call this directly. */
  async function tick(now = clock()) {
    if (!Number.isFinite(now)) {
      throw new Error("watchdog tick needs a finite clock value");
    }
    const snapshot = store.snapshot();
    const actions = [];

    for (const request of snapshot.requests) {
      if (request.state === STATE.OFFERED) {
        const outcome = await expireOffers(request.id, now);
        if (outcome) actions.push(outcome);
      } else if (request.state === STATE.LOCKED) {
        const outcome = await watchLocked(request.id, now);
        if (outcome) actions.push(outcome);
      }
    }

    return actions;
  }

  async function runTick() {
    if (running) return;
    running = true;
    try {
      await tick();
    } catch (error) {
      if (logger) logger(error);
      else console.error(error);
    } finally {
      running = false;
    }
  }

  function start({ intervalMs = config.WATCHDOG_TICK_MS } = {}) {
    if (timer) return;
    timer = setInterval(() => {
      void runTick();
    }, intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { tick, start, stop };
}
