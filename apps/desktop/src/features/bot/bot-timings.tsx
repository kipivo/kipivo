import { useTranslations } from "@kipivo/i18n/desktop";
import { Badge, Card, CardContent, CardHeader } from "@kipivo/ui/web";
import { botSelectionKey } from "../../lib/bot-drafts";
import { replySamples, summarizeReplies, type ReplySample } from "../../lib/bot-timings";

function seconds(ms?: number) {
  return ms === undefined ? "—" : (ms / 1000).toFixed(2) + " s";
}

export function ReplyTiming({ sample }: { sample?: ReplySample }) {
  const t = useTranslations();
  if (!sample || sample.failed) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
      {sample.switched && (
        <Badge size="sm" tone="warning">
          {t("studio.usedFallback")}
        </Badge>
      )}
      {t("studio.replyTime", { first: seconds(sample.firstMs), total: seconds(sample.totalMs) })}
    </span>
  );
}

export function ResponseStats({ userId, botId }: { userId: string; botId: string }) {
  const t = useTranslations();
  const stats = summarizeReplies(replySamples(botSelectionKey(userId), botId));
  return (
    <Card>
      <CardHeader title={t("studio.responseStats")} description={t("studio.statsHint")} />
      <CardContent className={stats.length ? "overflow-auto p-0" : "py-4"}>
        {stats.length ? (
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="border-b border-border bg-muted/60 text-muted-foreground">
              <tr>
                {(["model", "okCount", "failCount", "medianFirst", "medianTotal"] as const).map(
                  (label) => (
                    <th className="whitespace-nowrap px-3 py-2 font-medium" key={label}>
                      {t(`studio.${label}`)}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {stats.map((row) => (
                <tr key={row.model} className="border-t border-border/60 hover:bg-muted/30">
                  <td className="max-w-48 break-words px-3 py-2 font-medium">{row.model}</td>
                  <td className="px-3 py-2">{row.count}</td>
                  <td className="px-3 py-2">{row.failures}</td>
                  <td className="px-3 py-2">{seconds(row.first)}</td>
                  <td className="px-3 py-2">{seconds(row.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-xs text-muted-foreground">{t("studio.noSamples")}</p>
        )}
      </CardContent>
    </Card>
  );
}
