import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banner, BigButton, Icon, StatusBadge } from "../components";
import {
  cancelRequest,
  createRequest,
  getAmbulanceState,
  getHealth,
  pingRequest,
  simulateAmbulanceArrive,
  simulateAmbulanceLock,
  simulateAmbulanceReset,
  uploadSlip,
} from "../lib/api";
import { useServerNow } from "../lib/clock";
import { formatError } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { createPingQueue } from "../lib/pingQueue";
import { createReplay, replayRouteFromUrl } from "../lib/replay";
import { useSocket } from "../lib/useSocket";
import { useWakeLock } from "../lib/wakeLock";
import {
  SCREEN,
  hospitalFor,
  isActiveState,
  screenForRequest,
  shouldShowDestinationChanged,
} from "./screen";
import ArrivedScreen from "./screens/ArrivedScreen";
import BedTypeScreen from "./screens/BedTypeScreen";
import CameraScreen from "./screens/CameraScreen";
import ConsentScreen from "./screens/ConsentScreen";
import DestinationScreen from "./screens/DestinationScreen";
import NoBedScreen from "./screens/NoBedScreen";
import PassScreen from "./screens/PassScreen";
import WaitingScreen from "./screens/WaitingScreen";

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

function getPosition(timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        }),
      () => resolve(null),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: timeoutMs },
    );
  });
}

export default function AmbulanceApp({ token }) {
  const { t } = useI18n();
  const [boot, setBoot] = useState("loading");
  const [bootNonce, setBootNonce] = useState(0);
  const [flow, setFlow] = useState("CONSENT");
  const [request, setRequest] = useState(null);
  const [hospitals, setHospitals] = useState([]);
  const [serverTime, setServerTime] = useState(null);
  const [pingSec, setPingSec] = useState(15);
  const [simOn, setSimOn] = useState(false);
  const [photo, setPhoto] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [prompt, setPrompt] = useState(null);
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const [dismissedErFullAt, setDismissedErFullAt] = useState(null);

  const queue = useMemo(() => createPingQueue(), []);
  const replayRef = useRef(null);
  const replayPromiseRef = useRef(null);
  const [replayPoints, setReplayPoints] = useState(null);
  const photoRef = useRef(null);

  // GPS replay (§17.2): only with ?replay=<route> AND a simulator server
  // serving the route; otherwise real geolocation is used untouched.
  useEffect(() => {
    let alive = true;
    const routeId = replayRouteFromUrl();
    if (!routeId) return undefined;
    const promise = createReplay(routeId).then((replay) => {
      if (!alive || !replay) return null;
      replayRef.current = replay;
      setReplayPoints(replay.points?.() ?? null);
      setPingSec(10);
      return replay;
    });
    replayPromiseRef.current = promise;
    return () => {
      alive = false;
    };
  }, []);

  const resolvePosition = useCallback(async () => {
    if (replayRef.current) return replayRef.current.position();
    if (replayPromiseRef.current) {
      const replay = await replayPromiseRef.current.catch(() => null);
      if (replay) return replay.position();
    }
    return getPosition();
  }, []);
  const lastHospitalRef = useRef(null);
  const now = useServerNow(serverTime);

  const hospital = hospitalFor(request, hospitals);
  useEffect(() => {
    if (hospital) lastHospitalRef.current = hospital;
  }, [hospital]);

  /* --- boot ------------------------------------------------------------- */

  useEffect(() => {
    let alive = true;
    setBoot("loading");
    setError(null);

    (async () => {
      try {
        const state = await getAmbulanceState(token);
        if (!alive) return;
        setRequest(state.request ?? null);
        setHospitals(state.hospitals ?? []);
        setServerTime(state.serverTime ?? null);
        setBoot("ready");
      } catch (failure) {
        if (!alive) return;
        const code = failure?.code ?? "NETWORK";
        if (code === "UNAUTHORIZED" || code === "AUTH_EXPIRED" || code === "FORBIDDEN_ROLE") {
          setBoot("invalid");
          return;
        }
        setError(formatError(failure, t));
        setBoot("error");
        return;
      }

      try {
        const health = await getHealth();
        if (alive) {
          if (Number.isFinite(health?.pingSec)) setPingSec(health.pingSec);
          setSimOn(Boolean(health?.simulator));
        }
      } catch {
        // The default 15 s matches config.PING_SEC; a health failure must not
        // stop a driver from asking for a bed.
      }
    })();

    return () => {
      alive = false;
    };
  }, [token, bootNonce]);

  useEffect(() => {
    function up() {
      setOnline(true);
    }
    function down() {
      setOnline(false);
    }
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  /* --- realtime --------------------------------------------------------- */

  const { status: socketStatus } = useSocket({
    token,
    enabled: boot === "ready",
    handlers: {      "state:snapshot": (snapshot) => {
        if (snapshot?.role !== "AMBULANCE") return;
        setRequest(snapshot.request ?? null);
        if (Array.isArray(snapshot.hospitals)) setHospitals(snapshot.hospitals);
        if (snapshot.serverTime) setServerTime(snapshot.serverTime);
      },
      "request:updated": (payload) => {
        if (!payload?.request) return;
        setRequest(payload.request);
        if (payload.serverTime) setServerTime(payload.serverTime);
      },
      "watchdog:prompt": (payload) => {
        if (payload?.request) setRequest(payload.request);
        if (payload?.serverTime) setServerTime(payload.serverTime);
        if (payload?.reason) setPrompt(payload.reason);
      },
      "auth:expired": () => setBoot("invalid"),
    },
  });

  useEffect(() => {
    if (socketStatus === "live") setError(null);
  }, [socketStatus]);

  /* --- location pings and the offline queue ----------------------------- */

  const active = Boolean(request && isActiveState(request.state));
  const { active: wakeLockActive, supported: wakeLockSupported } = useWakeLock(active);

  useEffect(() => {
    if (!request || active) return;
    queue.clear();
  }, [request, active, queue]);

  useEffect(() => {
    if (!request || !active) return undefined;

    let stopped = false;
    let inFlight = false;
    const requestId = request.id;

    async function sendPing() {
      if (stopped || inFlight) return;
      inFlight = true;
      try {
        const position = await resolvePosition();
        if (!position || stopped) return;
        const entry = {
          requestId,
          lat: position.lat,
          lng: position.lng,
          ts: replayRef.current ? replayRef.current.ts() : Date.now(),
        };
        try {
          await pingRequest(token, requestId, {
            lat: entry.lat,
            lng: entry.lng,
            ts: entry.ts,
          });
        } catch (failure) {
          if (failure?.code === "NETWORK") queue.enqueue(entry);
        }
      } finally {
        inFlight = false;
      }
    }

    sendPing();
    const interval = setInterval(sendPing, Math.max(5, pingSec) * 1000);
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [token, request?.id, active, pingSec, queue]);

  useEffect(() => {
    if (!online || !request || !active) return undefined;
    let cancelled = false;

    queue
      .flush(
        async (entry) => {
          if (entry.requestId !== request.id) return;
          await pingRequest(token, entry.requestId, {
            lat: entry.lat,
            lng: entry.lng,
            ts: entry.ts,
            seq: entry.seq,
          });
        },
        {
          dropOn: (failure) =>
            ["INVALID_TIME", "REQUEST_NOT_FOUND", "FINAL", "FORBIDDEN_REQUEST"].includes(
              failure?.code,
            ),
        },
      )
      .then((result) => {
        if (!cancelled && result.sent > 0) setError(null);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [online, token, request?.id, active, queue]);

  /* --- photo ------------------------------------------------------------ */

  const replacePhoto = useCallback((next) => {
    if (photoRef.current) URL.revokeObjectURL(photoRef.current);
    photoRef.current = next?.url ?? null;
    setPhoto(next);
  }, []);

  useEffect(
    () => () => {
      if (photoRef.current) URL.revokeObjectURL(photoRef.current);
    },
    [],
  );

  function pickPhoto(file) {
    setError(null);
    if (!file.type.startsWith("image/")) {
      setError(t("error.INVALID_IMAGE"));
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setError(t("error.PHOTO_TOO_LARGE"));
      return;
    }
    replacePhoto({ file, url: URL.createObjectURL(file) });
  }

  async function uploadPhotoFor(requestId, file) {
    try {
      const result = await uploadSlip(token, requestId, file);
      setRequest(result.request);
      if (result.serverTime) setServerTime(result.serverTime);
      setError(null);
    } catch (failure) {
      if (failure?.code === "FINAL") return;
      setError(formatError(failure, t));
    }
  }

  /* --- actions ---------------------------------------------------------- */

  async function submit(bedClass, capability) {
    setBusy(true);
    setError(null);
    queue.clear();

    try {
      const gps = await resolvePosition();
      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

      const result = await createRequest(token, {
        bedClass,
        capability,
        idempotencyKey,
        gps,
      });

      setRequest(result.request);
      if (result.serverTime) setServerTime(result.serverTime);
      setFlow("CONSENT");
      if (photo?.file) uploadPhotoFor(result.request.id, photo.file);
    } catch (failure) {
      if (failure?.code === "ACTIVE_REQUEST_EXISTS") {
        try {
          const state = await getAmbulanceState(token);
          setRequest(state.request ?? null);
          setHospitals(state.hospitals ?? []);
          if (state.serverTime) setServerTime(state.serverTime);
          setError(null);
          return;
        } catch {
          // Fall through to the original message.
        }
      }
      setError(formatError(failure, t));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const result = await cancelRequest(token, request.id);
      setRequest(result.request);
      if (result.serverTime) setServerTime(result.serverTime);
      queue.clear();
    } catch (failure) {
      setError(formatError(failure, t));
    } finally {
      setBusy(false);
    }
  }

  async function simulateLock() {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const result = await simulateAmbulanceLock(token, request.id);
      if (result?.request) setRequest(result.request);
      if (result?.serverTime) setServerTime(result.serverTime);
    } catch (failure) {
      setError(formatError(failure, t));
    } finally {
      setBusy(false);
    }
  }

  async function simulateArrive() {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const result = await simulateAmbulanceArrive(token, request.id);
      if (result?.request) setRequest(result.request);
      if (result?.serverTime) setServerTime(result.serverTime);
    } catch (failure) {
      setError(formatError(failure, t));
    } finally {
      setBusy(false);
    }
  }

  async function resetTrip() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await simulateAmbulanceReset(token);
      startOver();
    } catch (failure) {
      setError(formatError(failure, t));
    } finally {
      setBusy(false);
    }
  }

  function startOver() {
    queue.clear();
    replayRef.current?.reset?.();
    replacePhoto(null);
    setRequest(null);
    setError(null);
    setPrompt(null);
    setDismissedErFullAt(null);
    setFlow("CONSENT");
    window.scrollTo?.(0, 0);
  }

  /* --- render ----------------------------------------------------------- */

  if (boot === "loading") {
    return (
      <div className="amb-shell">
        <div className="amb-boot" role="status">
          <span className="amb-boot__spinner" aria-hidden="true" />
          <span className="meta">{t("common.loading")}</span>
        </div>
      </div>
    );
  }

  if (boot === "invalid") {
    return (
      <div className="amb-shell">
        <div className="amb-centered stack stack--lg">
          <span className="amb-empty__icon amb-empty__icon--bad">
            <Icon name="warn" size={40} />
          </span>
          <h1 className="amb-title">{t("app.title")}</h1>
          <p className="amb-lede">{t("error.invalidToken")}</p>
        </div>
      </div>
    );
  }

  if (boot === "error") {
    return (
      <div className="amb-shell">
        <div className="amb-centered stack stack--lg">
          <Banner tone="bad" icon="warn">
            {error ?? t("error.generic")}
          </Banner>
          <BigButton
            variant="primary"
            size="lg"
            block
            onClick={() => setBootNonce((value) => value + 1)}
          >
            {t("common.retry")}
          </BigButton>
        </div>
      </div>
    );
  }

  let body = null;

  if (!request) {
    if (flow === "CAMERA") {
      body = (
        <CameraScreen
          photo={photo}
          onFile={pickPhoto}
          onUse={() => setFlow("BED_TYPE")}
          onSkip={() => {
            replacePhoto(null);
            setFlow("BED_TYPE");
          }}
          error={error}
        />
      );
    } else if (flow === "BED_TYPE") {
      body = (
        <BedTypeScreen
          photo={photo}
          busy={busy}
          error={error}
          onSubmit={submit}
        />
      );
    } else {
      body = <ConsentScreen onStart={() => setFlow("CAMERA")} />;
    }
  } else if (shouldShowDestinationChanged(request, dismissedErFullAt)) {
    body = (
      <DestinationScreen
        hospitalName={lastHospitalRef.current?.name}
        onContinue={() => setDismissedErFullAt(request.erFullAt)}
      />
    );
  } else {
    const screen = screenForRequest(request);
    if (screen === SCREEN.WAITING) {
      body = (
        <WaitingScreen
          request={request}
          hospital={hospital}
          route={replayPoints}
          pingSec={pingSec}
          online={online}
          prompt={prompt}
          error={error}
          busy={busy}
          onSimulateLock={simOn ? simulateLock : null}
          onCancel={cancel}
        />
      );
    } else if (screen === SCREEN.PASS) {
      body = (
        <PassScreen
          request={request}
          hospital={hospital}
          route={replayPoints}
          now={now}
          online={online}
          error={error}
          busy={busy}
          onSimulateArrive={simOn ? simulateArrive : null}
        />
      );
    } else if (screen === SCREEN.NO_BED) {
      body = <NoBedScreen request={request} onStartOver={startOver} />;
    } else if (screen === SCREEN.ARRIVED) {
      body = <ArrivedScreen onDone={startOver} />;
    } else {
      body = (
        <div className="amb-centered stack stack--lg">
          <StatusBadge tone="warn" icon="hourglass">
            {request.state ?? "UNKNOWN"}
          </StatusBadge>
          <p className="amb-lede">{t("error.generic")}</p>
        </div>
      );
    }
  }

  return (
    <div className="amb-shell">
      <header className="amb-top">
        <span className="amb-brand">
          <Icon name="lock" size={18} />
          {t("app.title")}
        </span>
        <span className="row" style={{ gap: "var(--s-xs)" }}>
          {wakeLockSupported && wakeLockActive ? (
            <span className="meta" title={t("waiting.locked")}>
              <Icon name="signal" size={14} />
            </span>
          ) : null}
          {simOn && request ? (
            <button
              type="button"
              onClick={resetTrip}
              disabled={busy}
              style={{
                background: "rgba(255,255,255,0.16)",
                color: "#ffffff",
                border: "1px solid rgba(255,255,255,0.28)",
                borderRadius: 999,
                padding: "4px 10px",
                fontSize: 12,
                fontWeight: 600,
                cursor: busy ? "not-allowed" : "pointer",
              }}
            >
              New trip
            </button>
          ) : null}
          <span className="badge badge--sim">{t("app.prototype")}</span>
        </span>
      </header>

      {body}

      <footer className="amb-foot">
        <span className="meta">
          {online ? t("common.online") : t("common.offline")}
        </span>
      </footer>
    </div>
  );
}
