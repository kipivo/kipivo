import * as m from "@kipivo/i18n/messages";
import { useLocale } from "@kipivo/i18n";
import { approvalMode } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "./session";
import { Action, Body, LoadError, Pending, Section } from "./ui";

const quotaLabels = {
  bots: m.billingBots,
  runs: m.billingRuns,
  sandbox: m.billingSandbox,
};
const approvalModeLabels = {
  ask: m.settingsAsk,
  auto: m.settingsAuto,
  never: m.settingsNever,
} satisfies Record<(typeof approvalMode.options)[number], typeof m.settingsAsk>;

export function useAccountUsage(enabled = true) {
  const { client, workspaceId } = useSession();
  return useQuery({
    queryKey: ["settings", workspaceId, "usage"],
    queryFn: ({ signal }) => client.rpc.settings.usage({ workspaceId }, { signal }),
    staleTime: 30_000,
    enabled,
  });
}

export function AccountUsageSettings({
  showUsage = true,
  showApproval = true,
}: {
  showUsage?: boolean;
  showApproval?: boolean;
}) {
  const { client, workspaceId } = useSession();
  const { locale, t } = useLocale();
  const cache = useQueryClient();
  const preferencesKey = ["settings", workspaceId] as const;
  const preferences = useQuery({
    queryKey: preferencesKey,
    queryFn: ({ signal }) => client.rpc.settings.get({ workspaceId }, { signal }),
  });
  const usage = useAccountUsage(showUsage);
  const figures = (period: "day" | "month") => ({
    queryKey: ["usage", workspaceId, period],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      client.rpc.usage.summary({ workspaceId, period, dimension: "model" }, { signal }),
    enabled: showUsage,
  });
  const day = useQuery(figures("day")).data;
  const month = useQuery(figures("month")).data;
  const save = useMutation({
    mutationFn: (defaultApprovalMode: (typeof approvalMode.options)[number]) =>
      client.rpc.settings.saveAccount({ defaultApprovalMode }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["settings"] }),
  });
  const currency = new Intl.NumberFormat(locale, { currency: "USD", style: "currency" });
  function amount(used: number, limit?: number | null) {
    const formatted = currency.format(used / 100);
    return limit == null
      ? formatted
      : t(m.settingsBudgetStatus, { used: formatted, limit: currency.format(limit / 100) });
  }
  return (
    <>
      {showUsage && (
        <Section title={t(m.settingsUsage)}>
          {usage.isPending ? (
            <Pending />
          ) : usage.isError ? (
            <LoadError retry={usage.refetch} />
          ) : (
            <>
              <Body>
                {t(m.settingsToday, {
                  amount: amount(
                    usage.data.todayCents,
                    preferences.data?.account.dailySpendLimitCents,
                  ),
                })}
              </Body>
              <Body>
                {t(m.settingsMonth, {
                  amount: amount(
                    usage.data.monthCents,
                    preferences.data?.account.monthlySpendLimitCents,
                  ),
                })}
              </Body>
              <Body>
                {t(m.settingsWorkspaceToday, {
                  amount: amount(
                    usage.data.workspaceTodayCents,
                    preferences.data?.workspace.dailySpendLimitCents,
                  ),
                })}
              </Body>
            </>
          )}
        </Section>
      )}
      {showUsage && day && month && (
        <Section title={t(m.usageTitle)}>
          <Body>
            {t(m.usageDay)} {t(m.usageTokens)}:{" "}
            {(day.totals.input + day.totals.output).toLocaleString(locale)}
          </Body>
          <Body>
            {t(m.usageMonth)} {t(m.usageTokens)}:{" "}
            {(month.totals.input + month.totals.output).toLocaleString(locale)}
          </Body>
          {month.quota &&
            (["bots", "runs", "sandbox"] as const).map((key) => {
              const { used, limit } = month.quota![key];
              return (
                <Body key={key}>
                  {t(quotaLabels[key])} {limit ? Math.round((used / limit) * 100) : 0}%
                </Body>
              );
            })}
        </Section>
      )}
      {showApproval && (
        <Section title={t(m.settingsApproval)}>
          {preferences.isPending ? (
            <Pending />
          ) : preferences.isError ? (
            <LoadError retry={preferences.refetch} />
          ) : (
            approvalMode.options.map((mode) => {
              const selected = (preferences.data.account.defaultApprovalMode ?? "ask") === mode;
              return (
                <Action
                  key={mode}
                  label={t(approvalModeLabels[mode])}
                  kind={selected ? "primary" : "secondary"}
                  disabled={selected || save.isPending}
                  onPress={() => save.mutate(mode)}
                />
              );
            })
          )}
          {save.isError && <Body tone="danger">{t(m.settingsFailed)}</Body>}
        </Section>
      )}
    </>
  );
}
