import { BigButton, Icon, StatusBadge } from "../../components";
import { useI18n } from "../../lib/i18n";

export default function DestinationScreen({ hospitalName, onContinue }) {
  const { t } = useI18n();

  return (
    <section className="amb-screen">
      <div className="amb-screen__body stack stack--lg">
        <StatusBadge tone="warn" icon="nav">
          {t("destination.title")}
        </StatusBadge>

        <header className="stack">
          <h1 className="amb-title">{t("destination.title")}</h1>
          <p className="amb-lede">
            {hospitalName
              ? t("destination.bodyNamed", { name: hospitalName })
              : t("destination.body")}
          </p>
        </header>

        <div className="amb-empty">
          <span className="amb-empty__icon amb-empty__icon--warn">
            <Icon name="nav" size={44} />
          </span>
        </div>
      </div>

      <div className="amb-screen__actions">
        <BigButton variant="primary" size="lg" block icon="arrow" onClick={onContinue}>
          {t("destination.continue")}
        </BigButton>
      </div>
    </section>
  );
}
