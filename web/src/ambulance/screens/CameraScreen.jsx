import { useRef } from "react";
import { Banner, BigButton, Icon } from "../../components";
import { useI18n } from "../../lib/i18n";

export default function CameraScreen({ photo, onFile, onUse, onSkip, error }) {
  const { t } = useI18n();
  const inputRef = useRef(null);

  function openPicker() {
    inputRef.current?.click();
  }

  function pick(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) onFile(file);
  }

  return (
    <section className="amb-screen">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        onChange={pick}
        aria-label={t("camera.take")}
      />

      <div className="amb-screen__body stack stack--lg">
        <header className="stack">
          <h1 className="amb-title">{t("camera.title")}</h1>
          <p className="amb-lede">{t("camera.body")}</p>
        </header>

        {error ? (
          <Banner tone="bad" icon="warn">
            {error}
          </Banner>
        ) : null}

        {photo ? (
          <figure className="amb-photo">
            <img src={photo.url} alt={t("camera.attached")} />
            <figcaption className="meta">{t("camera.ready")}</figcaption>
          </figure>
        ) : (
          <button type="button" className="amb-camera" onClick={openPicker}>
            <span className="amb-camera__icon">
              <Icon name="camera" size={30} />
            </span>
            <span className="amb-camera__label">{t("camera.take")}</span>
            <span className="meta">{t("camera.body")}</span>
          </button>
        )}

        <Banner tone="info" icon="shield">
          {t("consent.privacyRule")}
        </Banner>
      </div>

      <div className="amb-screen__actions stack">
        {photo ? (
          <>
            <BigButton variant="primary" size="lg" block icon="check" onClick={onUse}>
              {t("camera.use")}
            </BigButton>
            <BigButton size="lg" block onClick={openPicker}>
              {t("camera.retake")}
            </BigButton>
          </>
        ) : (
          <BigButton variant="primary" size="lg" block icon="camera" onClick={openPicker}>
            {t("camera.take")}
          </BigButton>
        )}
        <BigButton variant="quiet" size="lg" block onClick={onSkip}>
          {t("camera.skip")}
        </BigButton>
      </div>
    </section>
  );
}
