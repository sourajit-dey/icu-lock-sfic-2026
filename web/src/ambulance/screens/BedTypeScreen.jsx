import { useState } from "react";
import { Banner, BigButton, Icon, cx } from "../../components";
import { BED_CLASSES, CAPABILITIES } from "../../lib/format";
import { useI18n } from "../../lib/i18n";

const CLASS_ICON = {
  L3_VENT: "vent",
  L2_ICU: "bed",
  SISTER_QUOTA: "pin",
};

export default function BedTypeScreen({ photo, busy, error, onSubmit }) {
  const { t } = useI18n();
  const [bedClass, setBedClass] = useState(null);
  const [capability, setCapability] = useState(null);

  function submit(event) {
    event.preventDefault();
    if (!bedClass || busy) return;
    onSubmit(bedClass, capability);
  }

  return (
    <form className="amb-screen" onSubmit={submit}>
      <div className="amb-screen__body stack stack--lg">
        <header className="stack">
          <h1 className="amb-title">{t("bed.title")}</h1>
          <p className="amb-lede">{t("bed.body")}</p>
        </header>

        {error ? (
          <Banner tone="bad" icon="warn">
            {error}
          </Banner>
        ) : null}

        <div className="amb-classes" role="radiogroup" aria-label={t("bed.title")}>
          {BED_CLASSES.map((code) => (
            <button
              key={code}
              type="button"
              role="radio"
              aria-checked={bedClass === code}
              className={cx("amb-class", bedClass === code && "amb-class--on")}
              onClick={() => setBedClass(code)}
            >
              <span className="amb-class__icon">
                <Icon name={CLASS_ICON[code]} size={24} />
              </span>
              <span className="amb-class__text">
                <strong>{t(`bed.${code}`)}</strong>
                <span className="meta">{t(`bed.${code}.sub`)}</span>
              </span>
              <span className="amb-class__check" aria-hidden="true">
                {bedClass === code ? <Icon name="check" size={20} /> : null}
              </span>
            </button>
          ))}
        </div>

        <div className="field">
          <span className="field__label">{t("bed.capability")}</span>
          <div className="amb-chips">
            {CAPABILITIES.map((entry) => (
              <button
                key={entry.code}
                type="button"
                className={cx("amb-chip", capability === entry.code && "amb-chip--on")}
                aria-pressed={capability === entry.code}
                onClick={() => setCapability(capability === entry.code ? null : entry.code)}
              >
                {t(entry.key)}
              </button>
            ))}
            <button
              type="button"
              className={cx("amb-chip", capability === null && "amb-chip--on")}
              aria-pressed={capability === null}
              onClick={() => setCapability(null)}
            >
              {t("bed.none")}
            </button>
          </div>
        </div>

        {photo ? <p className="meta">{t("bed.photoNote")}</p> : null}
      </div>

      <div className="amb-screen__actions">
        <BigButton
          as="button"
          type="submit"
          variant="primary"
          size="lg"
          block
          icon="arrow"
          disabled={!bedClass || busy}
        >
          {busy ? t("bed.submitting") : t("bed.submit")}
        </BigButton>
      </div>
    </form>
  );
}
