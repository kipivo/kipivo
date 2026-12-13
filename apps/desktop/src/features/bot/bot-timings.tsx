import { useTranslations } from "@kipivo/i18n/desktop";
import { botSelectionKey } from "../../lib/bot-drafts";
import { replySamples, summarizeReplies, type ReplySample } from "../../lib/bot-timings";

function seconds(ms?: number) {
  return ms === undefined ? "—" : (ms / 1000).toFixed(2) + " s";
}

export function ReplyTiming({ sample }: { sample?: ReplySample }) {
  const t = useTranslations();
  if (!sample || sample.failed) return null;
  return (
    <span className="text-xs tabular-nums text-muted-foreground">
      {sample.switched && (
        <strong className="mr-2 text-foreground">{t("studio.usedFallback")}</strong>
      )}
      {t("studio.replyTime", { first: seconds(sample.firstMs), total: seconds(sample.totalMs) })}
    </span>
  );
}

export function ResponseStats({ userId, botId }: { userId: string; botId: string }) {
  const t = useTranslations();
  const stats = summarizeReplies(replySamples(botSelectionKey(userId), botId));
  return (
    <section className="space-y-2 border-t border-border pt-4">
      <h3 className="font-medium">{t("studio.responseStats")}</h3>
      <p className="text-xs text-muted-foreground">{t("studio.statsHint")}</p>
      {stats.length ? (
        <div className="overflow-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr>
                {(["model", "okCount", "failCount", "medianFirst", "medianTotal"] as const).map(
                  (label) => (
                    <th className="whitespace-nowrap p-2" key={label}>
                      {t(`studio.${label}`)}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {stats.map((row) => (
                <tr key={row.model} className="border-t border-border">
                  <td className="max-w-48 break-words p-2">{row.model}</td>
                  <td className="p-2">{row.count}</td>
                  <td className="p-2">{row.failures}</td>
                  <td className="p-2">{seconds(row.first)}</td>
                  <td className="p-2">{seconds(row.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("studio.noSamples")}</p>
      )}
    </section>
  );
}
