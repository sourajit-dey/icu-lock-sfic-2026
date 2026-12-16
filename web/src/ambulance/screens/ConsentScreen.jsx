import { Banner, BigButton, Icon } from "../../components";
import { LANGUAGES, useI18n } from "../../lib/i18n";

export default function ConsentScreen({ onStart }) {
  const { t, lang, setLang } = useI18n();

  return (
    <section className="amb-screen">
      <div className="amb-screen__body stack stack--lg">
        <Banner tone="proto" className="amb-banner">
          <strong>{t("app.prototype")}.</strong> {t("app.prototypeBody")}
        </Banner>

        <header className="stack">
          <h1 className="amb-title">{t("consent.title")}</h1>
          <p className="amb-lede">{t("consent.body")}</p>
        </header>

        <div className="card">
          <div className="card__head">
            <div>
              <h2 className="card__title">{t("consent.privacyTitle")}</h2>
            </div>
          </div>
          <p className="amb-copy">{t("consent.privacyBody")}</p>
          <div className="amb-rule">
            <span className="badge badge--warn">
              <Icon name="warn" size={14} />
              {t("consent.privacyRule")}
            </span>
          </div>
        </div>

        <div className="field">
          <span className="field__label">{t("consent.language")}</span>
          <div className="amb-langs" role="group" aria-label={t("consent.language")}>
            {LANGUAGES.map((language) => (
              <button
                key={language.code}
                type="button"
                className={`amb-lang${lang === language.code ? " amb-lang--on" : ""}`}
                aria-pressed={lang === language.code}
                onClick={() => setLang(language.code)}
              >
                {language.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="amb-screen__actions">
        <BigButton variant="primary" size="lg" block onClick={onStart}>
          {t("consent.start")}
        </BigButton>
      </div>
    </section>
  );
}
