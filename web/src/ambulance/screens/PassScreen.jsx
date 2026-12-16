import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Banner, BigButton, PassCard } from "../../components";
import { formatEta, haversineKm, mapsUrl, shortId } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import AmbulanceMap from "../AmbulanceMap";
import Vitals from "../Vitals";

export default function PassScreen({
  request,
  hospital,
  route,
  now,
  online,
  error,
  busy = false,
  onSimulateArrive = null,
}) {
  const { t } = useI18n();
  const [qrSrc, setQrSrc] = useState(null);

  useEffect(() => {
    let active = true;
    if (!request.pass) {
      setQrSrc(null);
      return undefined;
    }

    QRCode.toDataURL(request.pass, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 480,
      color: { dark: "#1d1d1f", light: "#ffffff" },
    })
      .then((url) => {
        if (active) setQrSrc(url);
      })
      .catch(() => {
        if (active) setQrSrc(null);
      });

    return () => {
      active = false;
    };
  }, [request.pass]);

  const ambulance = request.lastPing
    ? { lat: request.lastPing.lat, lng: request.lastPing.lng }
    : null;
  const distanceKm = haversineKm(ambulance, hospital?.coordinates);
  const navigate = mapsUrl(hospital);
  const etaText = Number.isFinite(request.etaMin)
    ? `${t("waiting.eta")} ${formatEta(request.etaMin, t)}`
    : t("waiting.etaUnknown");

  const labels = {
    bedHeldAt: t("pass.title"),
    locked: t("waiting.locked"),
    expires: t("pass.expires"),
    epoch: t("pass.epoch"),
    show: t("pass.show"),
    navigate: t("pass.navigate"),
    call: t("pass.call"),
    eta: t("waiting.eta"),
    etaUnknown: t("waiting.etaUnknown"),
  };

  function onNavigate() {
    if (navigate) window.location.assign(navigate);
  }

  function onCall() {
    window.location.assign("tel:108");
  }

  return (
    <section className="amb-screen">
      <div className="amb-screen__body stack stack--lg">
        <Banner tone="proto" className="amb-banner">
          <strong>{t("app.prototype")}.</strong> {t("app.prototypeBody")}
        </Banner>

        {online ? null : (
          <Banner tone="warn" icon="signal">
            {t("waiting.offline")}
          </Banner>
        )}
        {error ? (
          <Banner tone="bad" icon="warn">
            {error}
          </Banner>
        ) : null}

        {request.pass ? null : (
          <Banner tone="bad" icon="warn">
            {t("waiting.noPass")}
          </Banner>
        )}

        <PassCard
          hospitalName={hospital?.name ?? request.acceptedHospitalId ?? t("pass.hospitalFallback")}
          code={shortId(request.id)}
          epoch={request.lockEpoch ?? 0}
          etaMin={request.etaMin}
          distanceKm={distanceKm}
          endsAt={request.lockExpiresAt ?? new Date(now).toISOString()}
          now={now}
          qrSrc={qrSrc}
          mapSlot={
            <AmbulanceMap
              ambulance={ambulance}
              hospital={hospital}
              route={route}
              height={160}
              labels={{
                empty: t("waiting.etaUnknown"),
                ambulance: t("waiting.eta"),
                hospital: hospital?.name,
              }}
            />
          }
          onNavigate={onNavigate}
          onCall={onCall}
          labels={labels}
          etaText={etaText}
        />

        <Vitals vitals={request.unverifiedVitals} />
        {request.unverifiedVitals ? (
          <p className="amb-note">{t("pass.unverified")}</p>
        ) : null}
        {onSimulateArrive ? (
          <BigButton size="lg" block variant="secondary" icon="check" onClick={onSimulateArrive} disabled={busy}>
            Simulate Gate Scan (Hospital Arrival)
          </BigButton>
        ) : null}
      </div>
    </section>
  );
}
