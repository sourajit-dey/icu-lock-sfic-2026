import { StatusBadge } from "../components";
import { useI18n } from "../lib/i18n";

const FIELDS = [
  ["ageYears", "vitals.age"],
  ["sex", "vitals.sex"],
  ["spo2", "vitals.spo2"],
  ["bp", "vitals.bp"],
  ["pulse", "vitals.pulse"],
  ["gcs", "vitals.gcs"],
  ["temperatureC", "vitals.temperatureC"],
  ["chiefComplaint", "vitals.chiefComplaint"],
];

function value(field, raw, t) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (field === "sex") return t(`vitals.${raw}`);
  if (field === "temperatureC") return `${raw} °C`;
  if (field === "spo2") return `${raw}%`;
  return String(raw);
}

/** Only the closed OCR allowlist. A photo is never shown here. */
export default function Vitals({ vitals, title }) {
  const { t } = useI18n();
  if (!vitals) return null;

  const entries = FIELDS.map(([field, key]) => {
    const shown = value(field, vitals[field], t);
    return shown ? { field, label: t(key), shown } : null;
  }).filter(Boolean);

  if (entries.length === 0) return null;

  return (
    <section className="amb-vitals" aria-label={title ?? t("waiting.vitals")}>
      <div className="row row--between">
        <span className="field__label">{title ?? t("waiting.vitals")}</span>
        <StatusBadge tone="warn" icon="hourglass">
          {t("waiting.vitals")}
        </StatusBadge>
      </div>
      <dl>
        {entries.map((entry) => (
          <div key={entry.field}>
            <dt>{entry.label}</dt>
            <dd>{entry.shown}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
