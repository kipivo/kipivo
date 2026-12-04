import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Notice, Select } from "@kipivo/ui";
import {
  usageDimension,
  usagePeriod,
  type UsageDimension,
  type UsagePeriod,
} from "@kipivo/protocol";
import { saveDownloadedFile } from "@kipivo/diff/attachments";
import { useConsole } from "./context";

const periodLabels = {
  day: m.usageDay,
  week: m.usageWeek,
  month: m.usageMonth,
} satisfies Record<UsagePeriod, typeof m.usageDay>;
const dimensionLabels = {
  bot: m.usageBot,
  model: m.usageModel,
  member: m.usageMember,
} satisfies Record<UsageDimension, typeof m.usageBot>;
const quotaLabels = {
  bots: m.billingBots,
  runs: m.billingRuns,
  sandbox: m.billingSandbox,
};
const columnLabels = {
  input: m.usageInput,
  output: m.usageOutput,
  cacheRead: m.usageCacheRead,
  cacheWrite: m.usageCacheWrite,
  reasoning: m.usageReasoning,
  sandboxSeconds: m.usageSandboxSeconds,
  storageBytes: m.usageStorageBytes,
  microcents: m.usageMicrocents,
};

export function UsageSettings({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const [period, setPeriod] = useState<UsagePeriod>("month");
  const [dimension, setDimension] = useState<UsageDimension>("bot");
  const report = useQuery({
    queryKey: ["usage", workspaceId, period, dimension],
    queryFn: ({ signal }) =>
      client.rpc.usage.summary({ workspaceId, period, dimension }, { signal }),
  });
  const download = useMutation({
    mutationFn: async () => {
      const csv = await client.exportUsage(workspaceId, period);
      saveDownloadedFile(await csv.blob(), "kipivo-usage.csv");
    },
  });
  const number = new Intl.NumberFormat(locale);
  const currency = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  });
  const peak = Math.max(1, ...(report.data?.trend ?? []).map(({ microcents }) => microcents));
  const columns = [
    "input",
    "output",
    "cacheRead",
    "cacheWrite",
    "reasoning",
    "sandboxSeconds",
    "storageBytes",
    "microcents",
  ] as const;
  type Totals = NonNullable<typeof report.data>["totals"];
  const format = (key: (typeof columns)[number], value: Totals) =>
    key === "microcents" ? currency.format(value[key] / 100_000_000) : number.format(value[key]);
  return (
    <section className="grid gap-4 rounded-panel border border-border bg-card p-4 sm:p-5">
      <h2 className="font-semibold">{t(m.usageTitle)}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <Select
          label={t(m.usagePeriod)}
          value={period}
          items={usagePeriod.options.map((value) => ({
            value,
            label: t(periodLabels[value]),
          }))}
          onValueChange={setPeriod}
        />
        <Select
          label={t(m.usageDimension)}
          value={dimension}
          items={usageDimension.options.map((value) => ({
            value,
            label: t(dimensionLabels[value]),
          }))}
          onValueChange={setDimension}
        />
        <Button variant="secondary" disabled={download.isPending} onClick={() => download.mutate()}>
          {t(m.usageExport)}
        </Button>
      </div>
      {(report.isError || download.isError) && <Notice>{t(m.settingsFailed)}</Notice>}
      {report.data && (
        <>
          {report.data.quota && (
            <ul className="grid gap-2 text-sm sm:grid-cols-3">
              {(["bots", "runs", "sandbox"] as const).map((key) => {
                const { used, limit } = report.data!.quota![key];
                return (
                  <li className="grid gap-1" key={key}>
                    <span>
                      {t(quotaLabels[key])}{" "}
                      {number.format(key === "sandbox" ? Math.floor(used / 60) : used)} /{" "}
                      {number.format(key === "sandbox" ? limit / 60 : limit)}
                    </span>
                    <progress
                      aria-label={t(quotaLabels[key])}
                      value={used}
                      max={limit || 1}
                      className="w-full"
                    />
                  </li>
                );
              })}
            </ul>
          )}
          <figure className="grid gap-2">
            <figcaption className="text-sm font-medium">{t(m.usageTrend)}</figcaption>
            {report.data.trend.length ? (
              <ul className="grid gap-1">
                {report.data.trend.map((point) => (
                  <li
                    key={point.date}
                    className="grid grid-cols-[7rem_1fr_auto] items-center gap-2 text-sm"
                  >
                    <time dateTime={point.date}>{point.date}</time>
                    <progress
                      aria-label={point.date}
                      value={point.microcents}
                      max={peak}
                      className="w-full"
                    />
                    <span>{format("microcents", point)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{t(m.settingsNoUsage)}</p>
            )}
          </figure>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b">
                  <th scope="col">{t(dimensionLabels[dimension])}</th>
                  {columns.map((key) => (
                    <th className="px-2" scope="col" key={key}>
                      {t(columnLabels[key])}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.data.rows.map((item) => (
                  <tr className="border-b" key={item.key}>
                    <th scope="row">{item.label || t(m.settingsNoBot)}</th>
                    {columns.map((key) => (
                      <td className="px-2 tabular-nums" key={key}>
                        {format(key, item)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{t(m.usageTotal)}</th>
                  {columns.map((key) => (
                    <td className="px-2 tabular-nums" key={key}>
                      {format(key, report.data.totals)}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
