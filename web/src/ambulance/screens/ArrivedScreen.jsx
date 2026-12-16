import { BigButton, Icon, StatusBadge } from "../../components";
import { useI18n } from "../../lib/i18n";

export default function ArrivedScreen({ onDone }) {
  const { t } = useI18n();

  return (
    <section className="amb-screen">
      <div className="amb-screen__body stack stack--lg">
        <StatusBadge tone="ok" icon="check">
          {t("arrived.title")}
        </StatusBadge>

        <header className="stack">
          <h1 className="amb-title">{t("arrived.title")}</h1>
          <p className="amb-lede">{t("arrived.body")}</p>
        </header>

        <div className="amb-empty">
          <span className="amb-empty__icon amb-empty__icon--ok">
            <Icon name="check" size={44} />
          </span>
        </div>
      </div>

      <div className="amb-screen__actions">
        <BigButton variant="primary" size="lg" block onClick={onDone}>
          {t("arrived.done")}
        </BigButton>
      </div>
    </section>
  );
}
