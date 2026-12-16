import { BigButton, Icon, StatusBadge } from "../../components";
import { useI18n } from "../../lib/i18n";
import { noBedState } from "../screen";

export default function NoBedScreen({ request, onStartOver }) {
  const { t } = useI18n();
  const state = noBedState(request);

  function call() {
    window.location.assign("tel:108");
  }

  return (
    <section className="amb-screen">
      <div className="amb-screen__body stack stack--lg">
        <StatusBadge tone="bad" icon="warn">
          {t("waiting.noPass")}
        </StatusBadge>

        <header className="stack">
          <h1 className="amb-title">{t(`noBed.${state}.title`)}</h1>
          <p className="amb-lede">{t(`noBed.${state}.body`)}</p>
        </header>

        <div className="amb-empty" aria-hidden="true">
          <span className="amb-empty__icon">
            <Icon name="bed" size={44} />
          </span>
        </div>
      </div>

      <div className="amb-screen__actions stack">
        <BigButton variant="primary" size="lg" block icon="signal" onClick={call}>
          {t("noBed.call")}
        </BigButton>
        <BigButton variant="quiet" size="lg" block onClick={onStartOver}>
          {t("noBed.startOver")}
        </BigButton>
      </div>
    </section>
  );
}
