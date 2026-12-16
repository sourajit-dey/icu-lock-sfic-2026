import {
  haversineKm,
  pointAtDistance,
  routeLengthKm,
} from "./seed.js";

/**
 * The scenario player (AGENT.md §17.2). It plays the hardcoded story in
 * `scenarios/story.json` against the *real* API over loopback HTTP: scripted
 * ambulances mint the same HMAC ambulance tokens a printed QR carries, create
 * requests, ping along real road polylines, and (only where the story needs a
 * background hospital action or the autopilot fallback) call the hospital
 * routes with a session token. Nothing is painted onto a screen by hand.
 *
 * Two clocks, honestly: pings carry *world* timestamps (`worldNowMs`), so the
 * jump guard and ETA smoothing see a 40 km/h ambulance at any stage speed.
 * The server's own timers (ACK SLA, lock expiry, freshness) stay on the
 * server clock; the story is paced so those windows still read correctly on
 * stage, and `scenario:check` exercises the timer branches deterministically
 * with a controllable clock.
 *
 * The hero vehicle (WB-01) belongs to the presenter's real phone. The player
 * never pings it unless the `autopilot_drive` fallback fires after the
 * wait-human timeout (rehearsal without the phone travelling).
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createSimPlayer({
  tokens,
  config,
  story,
  routes = {},
  getBaseUrl,
  makeFreshHospitals,
  resetWorld,
}) {
  const castByReg = new Map((story.cast ?? []).map((member) => [member.reg, member]));
  const heroReg = story.cast?.find((member) => member.role === "hero")?.reg ?? "WB-01";

  let runId = 0;
  let playing = false;
  let finished = false;
  let speed = config.SCENARIO_SPEED || 1;
  let autopilot = true;
  let currentStep = null;
  let stepResults = [];
  let timer = null;
  let lastTickRealMs = 0;
  let worldNowMs = 0;
  // reg -> { routeId, distKm, driving, silent, requestId, destinationHospitalId, bedClass }
  const runtime = new Map();

  const adminToken = () => tokens.issueAdminToken();
  const hospitalToken = (hospitalId) => tokens.issueHospitalToken(hospitalId);
  const ambulanceToken = (reg) => tokens.issueAmbulanceToken(reg);

  async function api(method, routePath, token, body) {
    const baseUrl = getBaseUrl?.();
    if (!baseUrl) throw new Error("Simulator base URL is not ready yet");
    const response = await fetch(`${baseUrl}${routePath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const parsed = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(parsed?.error ?? `HTTP ${response.status}`);
      error.status = response.status;
      error.code = parsed?.error ?? "HTTP_ERROR";
      throw error;
    }
    return parsed;
  }

  async function ambulanceState(reg) {
    const data = await api("GET", "/api/state", ambulanceToken(reg));
    return data.request ?? null;
  }

  async function adminOverview() {
    return api("GET", "/api/admin/overview", adminToken());
  }

  function routePoints(routeId) {
    return routes[routeId]?.points ?? routes[routeId] ?? null;
  }

  function positionOf(reg) {
    const entry = runtime.get(reg);
    const points = routePoints(entry?.routeId);
    if (!points) return null;
    return pointAtDistance(points, entry.distKm);
  }

  async function sendPing(reg, ts) {
    const entry = runtime.get(reg);
    if (!entry?.requestId || entry.silent) return;
    const position = positionOf(reg);
    if (!position) return;
    await api("POST", `/api/requests/${entry.requestId}/ping`, ambulanceToken(reg), {
      lat: position.lat,
      lng: position.lng,
      ts: Math.round(ts),
    }).catch(() => null);
  }

  async function waitFor(predicate, timeoutMs, myRun) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (myRun !== runId) return false;
      while (!playing && myRun === runId) await sleep(250);
      if (myRun !== runId) return false;
      const value = await predicate().catch(() => null);
      if (value) return value;
      await sleep(700);
    }
    return null;
  }

  async function createRequestFor(reg, { bedClass, gps }) {
    const created = await api("POST", "/api/requests", ambulanceToken(reg), {
      bedClass,
      gps,
      idempotencyKey: `sim-${runId}-${reg}`,
    });
    return created.request;
  }

  async function acceptAt(reg, hospitalId) {
    const request = await ambulanceState(reg);
    if (!request) throw new Error(`${reg} has no active request`);
    if (request.acceptedHospitalId === hospitalId) return request;
    const accepted = await api(
      "POST",
      `/api/hospital/offers/${request.id}/accept`,
      hospitalToken(hospitalId),
      {},
    );
    return accepted.request ?? request;
  }

  async function erFullAt(reg, hospitalId, sisterHospitalId) {
    const request = await ambulanceState(reg);
    if (!request) throw new Error(`${reg} has no active request`);
    const outcome = await api(
      "POST",
      `/api/hospital/requests/${request.id}/er-full`,
      hospitalToken(hospitalId),
      { sisterHospitalId },
    );
    return outcome.request ?? request;
  }

  async function driveStepBackground(myRun) {
    for (const member of story.cast ?? []) {
      if (member.role !== "background") continue;
      const points = routePoints(member.routeId);
      if (!points) continue;
      const entry = {
        routeId: member.routeId,
        distKm: 0,
        driving: true,
        silent: false,
        requestId: null,
        destinationHospitalId: member.destinationHospitalId,
        bedClass: member.bedClass,
      };
      runtime.set(member.reg, entry);
      const existing = await ambulanceState(member.reg).catch(() => null);
      if (existing) {
        entry.requestId = existing.id;
        if (existing.state === "LOCKED") continue;
        await acceptAt(member.reg, member.destinationHospitalId).catch(() => null);
        continue;
      }
      const request = await createRequestFor(member.reg, {
        bedClass: member.bedClass,
        gps: pointAtDistance(points, 0),
      });
      entry.requestId = request.id;
      const accepted = await acceptAt(member.reg, member.destinationHospitalId).catch(() => null);
      if (accepted) entry.requestId = accepted.id;
    }
    const ok = await waitFor(async () => {
      const overview = await adminOverview();
      const moving = (overview.ambulances ?? []).filter((a) =>
        ["WB-06", "WB-07"].includes(a.vehicleReg),
      );
      return moving.length >= 2 ? moving : null;
    }, 20_000, myRun);
    return {
      ok: Boolean(ok),
      detail: ok
        ? ok.map((a) => `${a.vehicleReg}:${a.state}@${a.acceptedHospitalId ?? "-"}`).join(", ")
        : "background ambulances did not appear",
    };
  }

  async function driveStepRace() {
    const racers = (story.cast ?? []).filter((m) => m.role === "race");
    const created = [];
    await Promise.all(
      racers.map(async (member) => {
        const points = routePoints(member.routeId);
        try {
          const request = await createRequestFor(member.reg, {
            bedClass: member.bedClass,
            gps: points ? pointAtDistance(points, 0) : undefined,
          });
          runtime.set(member.reg, {
            routeId: member.routeId,
            distKm: 0,
            driving: false,
            silent: false,
            requestId: request.id,
            destinationHospitalId: member.destinationHospitalId,
            bedClass: member.bedClass,
          });
          created.push(member.reg);
        } catch {
          /* recorded by the assertion below */
        }
      }),
    );
    await Promise.all(
      racers.map((member) =>
        acceptAt(member.reg, member.destinationHospitalId).catch(() => null),
      ),
    );
    await sleep(1200);
    const overview = await adminOverview();
    const atHospital = (overview.ambulances ?? []).filter(
      (a) => racers.some((m) => m.reg === a.vehicleReg),
    );
    const locked = atHospital.filter(
      (a) => a.state === "LOCKED" && a.acceptedHospitalId === "HOSP-C",
    );
    return {
      ok: locked.length === 1,
      detail: `${locked.length} locked at HOSP-C; states: ${atHospital
        .map((a) => `${a.vehicleReg}:${a.state}@${a.acceptedHospitalId ?? "-"}`)
        .join(", ")}`,
    };
  }

  async function driveStepSilent(myRun) {
    const member = (story.cast ?? []).find((m) => m.role === "silent");
    if (!member) return { ok: false, detail: "no silent cast member in story.json" };
    const points = routePoints(member.routeId);
    const entry = {
      routeId: member.routeId,
      distKm: 0,
      driving: true,
      silent: false,
      requestId: null,
      destinationHospitalId: member.destinationHospitalId,
      bedClass: member.bedClass,
    };
    runtime.set(member.reg, entry);
    const request = await createRequestFor(member.reg, {
      bedClass: member.bedClass,
      gps: points ? pointAtDistance(points, 0) : undefined,
    });
    entry.requestId = request.id;
    await acceptAt(member.reg, member.destinationHospitalId).catch(() => null);
    // Drive until LOCKED (or briefly), then go silent like a locked phone.
    await waitFor(async () => {
      const state = await ambulanceState(member.reg);
      return state?.state === "LOCKED" ? state : null;
    }, 30_000, myRun);
    entry.silent = true;
    entry.driving = false;
    const silentSince = await ambulanceState(member.reg).catch(() => null);
    return {
      ok: Boolean(entry.requestId),
      detail: `${member.reg} silent after ${silentSince?.state ?? "unknown"} (ETA ${
        silentSince?.etaMin ?? "?"
      } min); silence alone never frees the bed - the hospital is prompted`,
    };
  }

  async function heroRequest() {
    return ambulanceState(heroReg);
  }

  async function autopilotAcceptHero(hospitalId, myRun) {
    const accepted = await waitFor(async () => {
      const request = await heroRequest();
      if (!request) return null;
      if (request.acceptedHospitalId || request.state === "LOCKED" || request.state === "PRE_ACCEPTED") {
        return request;
      }
      if (!autopilot) return null;
      return acceptAt(heroReg, hospitalId).catch(() => null);
    }, 30_000, myRun);
    return accepted;
  }

  async function runStep(step, myRun) {
    currentStep = step.id;
    let result;
    switch (step.do) {
      case "setup-background":
        result = await driveStepBackground(myRun);
        break;
      case "request":
        result = await driveStepRace();
        break;
      case "go-silent":
        result = await driveStepSilent(myRun);
        break;
      case "wait-human": {
        const condition = step.params?.condition;
        const timeoutMs = (step.params?.timeoutSec ?? 60) * 1000;
        if (condition === "request-exists") {
          const found = await waitFor(() => heroRequest(), timeoutMs, myRun);
          result = {
            ok: Boolean(found),
            detail: found ? `${heroReg}:${found.state}` : "no hero request yet - scan the WB-01 QR",
          };
        } else if (condition === "hero-locked") {
          let locked = await waitFor(async () => {
            const request = await heroRequest();
            return request?.state === "LOCKED" ? request : null;
          }, timeoutMs, myRun);
          if (!locked && step.params?.autopilot_drive && autopilot && myRun === runId) {
            const member = castByReg.get(heroReg);
            const points = routePoints(member?.routeId);
            if (points) {
              const entry = runtime.get(heroReg) ?? {
                routeId: member.routeId,
                distKm: 0,
                driving: true,
                silent: false,
                requestId: null,
                destinationHospitalId: member.destinationHospitalId,
                bedClass: member.bedClass,
              };
              const request = await heroRequest();
              entry.requestId = request?.id ?? entry.requestId;
              entry.driving = true;
              runtime.set(heroReg, entry);
              locked = await waitFor(async () => {
                const state = await heroRequest();
                return state?.state === "LOCKED" ? state : null;
              }, 120_000, myRun);
            }
          }
          result = {
            ok: Boolean(locked),
            detail: locked ? `${heroReg} LOCKED at ${locked.acceptedHospitalId}` : "hero not locked yet",
          };
        } else {
          result = { ok: true, detail: "presenter step (no automated wait)" };
        }
        break;
      }
      case "hospital-action": {
        const action = step.params?.action;
        if (action === "accept") {
          const hospitalId =
            step.id === "sister-accept" ? "HOSP-E" : castByReg.get(heroReg)?.destinationHospitalId;
          const accepted = await autopilotAcceptHero(hospitalId, myRun);
          result = {
            ok: Boolean(accepted),
            detail: accepted
              ? `${heroReg}:${accepted.state}@${accepted.acceptedHospitalId ?? "-"}`
              : `no accept at ${hospitalId} yet`,
          };
        } else if (action === "er-full") {
          const done = await waitFor(async () => {
            const request = await heroRequest();
            if (!request) return null;
            if (request.erFullAt || request.lockEpoch > 0) return request;
            if (!autopilot) return null;
            const from = request.acceptedHospitalId ?? castByReg.get(heroReg)?.destinationHospitalId;
            // Sister of the hero destination in world.json is HOSP-E for HOSP-B.
            return erFullAt(heroReg, from, "HOSP-E").catch(() => null);
          }, (step.params?.autopilot_after_sec ?? 20) * 1000 + 15_000, myRun);
          result = {
            ok: Boolean(done),
            detail: done
              ? `epoch ${done.lockEpoch} state ${done.state}`
              : "ER Full not pressed yet",
          };
        } else if (action === "gate-scan") {
          const scanned = await waitFor(async () => {
            const request = await heroRequest();
            if (!request) return null;
            if (request.state === "OCCUPIED") return request;
            if (!autopilot || request.state !== "LOCKED") return null;
            const stateData = await api("GET", "/api/state", ambulanceToken(heroReg));
            const pass = stateData.request?.pass;
            if (!pass) return null;
            return api("POST", "/api/gate/scan", hospitalToken(request.acceptedHospitalId), {
              pass,
            }).then((outcome) => outcome.request).catch(() => null);
          }, 45_000, myRun);
          result = {
            ok: Boolean(scanned),
            detail: scanned ? `gate scan -> ${scanned.state}` : "pass not scanned yet",
          };
        } else {
          result = { ok: true, detail: `hospital-action ${action} (presenter)` };
        }
        break;
      }
      case "assert": {
        const check = step.params?.check;
        if (check === "audit-verifies") {
          const verified = await api("POST", "/api/admin/audit/verify", adminToken(), {}).catch(
            () => null,
          );
          result = {
            ok: Boolean(verified?.ok),
            detail: verified
              ? `chain ok=${verified.ok} events=${verified.seq ?? "?"}`
              : "audit verify unavailable",
          };
        } else {
          result = { ok: true, detail: "assert (recorded)" };
        }
        break;
      }
      default:
        result = { ok: true, detail: `step type ${step.do} recorded` };
    }
    stepResults.push({ step: step.id, expect: step.expect ?? null, ...result });
    return result;
  }

  async function execute(myRun) {
    for (const step of story.steps ?? []) {
      if (myRun !== runId) return;
      while (!playing && myRun === runId) await sleep(250);
      if (myRun !== runId) return;
      await runStep(step, myRun).catch((error) => {
        stepResults.push({
          step: step.id,
          expect: step.expect ?? null,
          ok: false,
          detail: error.message,
        });
      });
    }
    if (myRun === runId) {
      finished = true;
      currentStep = null;
    }
  }

  function tick() {
    if (!playing) {
      lastTickRealMs = Date.now();
      return;
    }
    const nowReal = Date.now();
    const realDtMs = Math.max(0, nowReal - lastTickRealMs);
    lastTickRealMs = nowReal;
    const worldDtMs = realDtMs * speed;
    worldNowMs += worldDtMs;
    const speedKmh = story.speedKmh ?? 40;
    for (const [reg, entry] of runtime) {
      if (!entry.driving || entry.silent || !entry.requestId) continue;
      entry.distKm += (speedKmh * worldDtMs) / 3_600_000;
      const points = routePoints(entry.routeId);
      if (points && entry.distKm >= routeLengthKm(points)) {
        entry.distKm = routeLengthKm(points);
        entry.driving = false;
      }
      void sendPing(reg, worldNowMs);
    }
  }

  function startTimer() {
    if (timer) return;
    lastTickRealMs = Date.now();
    worldNowMs = Date.now();
    timer = setInterval(tick, 1000);
    timer.unref?.();
  }

  function play() {
    playing = true;
    startTimer();
    if (!finished && !execute.running) {
      const myRun = runId;
      execute.running = true;
      execute(myRun).finally(() => {
        execute.running = false;
      });
    }
    return status();
  }

  function pause() {
    playing = false;
    return status();
  }

  async function resetStory() {
    runId += 1;
    playing = false;
    finished = false;
    execute.running = false;
    currentStep = null;
    stepResults = [];
    runtime.clear();
    worldNowMs = Date.now();
    lastTickRealMs = Date.now();
    if (resetWorld) await resetWorld(makeFreshHospitals(Date.now()));
    return status();
  }

  function setSpeed(nextSpeed) {
    const value = Number(nextSpeed);
    if (Number.isFinite(value) && value >= 1 && value <= 1000) speed = value;
    return status();
  }

  function setAutopilot(enabled) {
    autopilot = Boolean(enabled);
    return status();
  }

  function status() {
    return {
      simulator: true,
      playing,
      finished,
      speed,
      autopilot,
      currentStep,
      heroReg,
      worldNow: new Date(worldNowMs || Date.now()).toISOString(),
      cast: [...runtime.entries()].map(([reg, entry]) => {
        const position = positionOf(reg);
        return {
          reg,
          requestId: entry.requestId,
          state: entry.silent ? "SILENT" : entry.driving ? "MOVING" : "IDLE",
          destinationHospitalId: entry.destinationHospitalId,
          distanceKm: Math.round(entry.distKm * 10) / 10,
          position,
          distanceToDestinationKm:
            position && entry.destinationHospitalId
              ? Math.round(
                  haversineKm(
                    position,
                    routePoints(entry.routeId)?.at(-1) ?? position,
                  ) * 10,
                ) / 10
              : null,
        };
      }),
      steps: stepResults,
    };
  }

  return { play, pause, resetStory, setSpeed, setAutopilot, status };
}
