import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { aiReview } from "@kipivo/protocol";
import { Badge } from "@kipivo/ui";

const tone = { low: "positive", medium: "warning", high: "danger" } as const;
const riskLabels = { low: m.settingsLow, medium: m.settingsMedium, high: m.settingsHigh };
const sections = [
  ["security", m.reviewSecurityFindings],
  ["missingTests", m.reviewMissingTests],
  ["breakingChanges", m.reviewBreakingChanges],
] as const;

export function AiReview({ content }: { content?: string }) {
  const { t } = useLocale();
  const review = readReview(content);
  if (!review) return null;
  return (
    <section className="grid gap-2 rounded-panel border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t(m.reviewAiReview)}</h3>
        <Badge tone={tone[review.risk]}>{t(riskLabels[review.risk])}</Badge>
      </div>
      <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">{review.summary}</p>
      {sections.map(
        ([field, label]) =>
          !!review[field].length && (
            <div key={field} className="grid gap-1">
              <h4 className="text-xs font-semibold">{t(label)}</h4>
              <ul className="list-disc space-y-1 ps-5 text-sm">
                {review[field].map((item, index) => (
                  <li key={index} className="wrap-anywhere">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ),
      )}
    </section>
  );
}

function readReview(content?: string) {
  if (!content) return;
  try {
    return aiReview.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
}
