import { Banner, BigButton, Icon, StatusBadge } from "../../components";
import { bedClassLabel, formatEta, mapsUrl, stateLabel, stateTone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import AmbulanceMap from "../AmbulanceMap";
import Vitals from "../Vitals";

export default function WaitingScreen({
  request,
  hospital,
  route,
  pingSec,
  online,
  prompt,
  error,
  busy,
  onSimulateLock,
  onCancel,
}) {
  const { t } = useI18n();
  const preAccepted = request.state === "PRE_ACCEPTED";
  const pending = (request.offers ?? []).filter((offer) => offer.status === "PENDING").length;
  const asked = (request.offers ?? []).length;
  const navigate = mapsUrl(hospital);

  const ambulance = request.lastPing
    ? { lat: request.lastPing.lat, lng: request.lastPing.lng }
    : null;

  function cancel() {
    if (busy) return;
    if (window.confirm(t("waiting.cancelConfirm"))) onCancel();
  }

  return (
    <section className="amb-screen">
      <div className="amb-screen__body stack stack--lg">
        <header className="stack">
          <div className="row row--between">
            <span className="meta">{t("app.title")}</span>
            <StatusBadge tone={stateTone(request.state)}>{stateLabel(request.state, t)}</StatusBadge>
          </div>
          <h1 className="amb-title">
            {preAccepted ? t("waiting.pre") : t("waiting.offered")}
          </h1>
          <p className="amb-lede">
            {preAccepted ? t("waiting.preBody") : t("waiting.offeredBody", { sec: pingSec ?? 15 })}
          </p>
        </header>

        {online ? null : (
          <Banner tone="warn" icon="signal">
            {t("waiting.offline")}
          </Banner>
        )}
        {request.anomalyFlag ? (
          <Banner tone="warn" icon="warn">
            {t("waiting.anomaly")}
          </Banner>
        ) : null}
        {prompt === "SILENT" ? (
          <Banner tone="warn" icon="hourglass">
            {t("waiting.silent")}
          </Banner>
        ) : null}
        {prompt === "DIVERT" ? (
          <Banner tone="warn" icon="nav">
            {t("waiting.divert")}
          </Banner>
        ) : null}
        {error ? (
          <Banner tone="bad" icon="warn">
            {error}
          </Banner>
        ) : null}

        {preAccepted && hospital ? (
          <div className="amb-assigned">
            <span className="meta">Accepted hospital · Ready to lock</span>
            <h2 className="amb-assigned__name">{hospital.name}</h2>
            <span className="meta">
              {hospital.id} · Route shown below ({route?.length ? "live road route" : "direct corridor"})
            </span>
          </div>
        ) : null}

        <div className="amb-eta">
          <span className="amb-eta__label">{t("waiting.eta")}</span>
          <strong className="amb-eta__value">
            {Number.isFinite(request.etaMin) ? formatEta(request.etaMin, t) : "--"}
          </strong>
          <span className="meta">
            {bedClassLabel(request.bedClass, t)}
          </span>
        </div>

        <AmbulanceMap
          ambulance={ambulance}
          hospital={hospital}
          route={route}
          height={190}
          className="amb-map"
          labels={{
            empty: t("waiting.etaUnknown"),
            ambulance: t("waiting.eta"),
            hospital: hospital?.name,
          }}
        />

        <div className="amb-stats">
          <div>
            <span className="amb-stat__value">{asked}</span>
            <span className="meta">{t("waiting.asked")}</span>
          </div>
          <div>
            <span className="amb-stat__value">{pending}</span>
            <span className="meta">{t("waiting.pending")}</span>
          </div>
          <div>
            <span className="amb-stat__value">{request.lockEpoch ?? 0}</span>
            <span className="meta">{t("pass.epoch")}</span>
          </div>
        </div>

        <Vitals vitals={request.unverifiedVitals} />

        {preAccepted && navigate ? (
          <BigButton as="a" href={navigate} target="_blank" rel="noreferrer" size="lg" block icon="nav">
            {t("pass.navigate")}
          </BigButton>
        ) : (
          <p className="amb-note">
            <Icon name="lock" size={16} />
            {t("waiting.noPass")}
          </p>
        )}
      </div>

      <div className="amb-screen__actions stack">
        {onSimulateLock ? (
          <BigButton size="lg" block variant="secondary" icon="lock" onClick={onSimulateLock} disabled={busy}>
            Simulate Hospital Lock (Show QR)
          </BigButton>
        ) : null}
        <BigButton size="lg" block variant="quiet" onClick={cancel} disabled={busy}>
          {t("waiting.cancel")}
        </BigButton>
      </div>
    </section>
  );
}
