import { ResponseStats } from "./bot-timings";
import type { CoreRpcClient } from "@kipivo/client";
import type {
  Bot,
  BotUsage,
  BotUsagePolicy,
  BotUsageRow,
  BotSummary,
} from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { botField } from "./bot-settings";

type Props = { bot: Bot; rpc: CoreRpcClient };
function totals(rows: BotUsageRow[]) {
  return rows.reduce(
    (s, row) => ({
      requests: s.requests + row.requests,
      input: s.input + row.input,
      output: s.output + row.output,
      usd: s.usd + row.usd,
      unpriced: s.unpriced + row.unpriced,
      estimated: s.estimated + row.estimated,
    }),
    { requests: 0, input: 0, output: 0, usd: 0, unpriced: 0, estimated: 0 },
  );
}
export function BotUsagePane({ bot, rpc, userId }: Props & { userId: string }) {
  const t = useTranslations();
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const [state, setState] = useState<BotUsage>();
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [revision, reload] = useState(0);
  const [span, setSpan] = useState("today");
  const [filter, setFilter] = useState("");
  useEffect(() => {
    let live = true;
    setError(false);
    void rpc.botStudio.usage({ workspaceId: bot.workspaceId, botId: bot.id }).then(
      (v) => {
        if (live) setState(v);
      },
      () => {
        if (live) setError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [bot.workspaceId, bot.id, rpc, revision]);
  const rows =
    state?.rows.filter(
      (r) =>
        (span === "month" || r.day === state.today) &&
        (!filter || filter === (r.projectId ?? "multi")),
    ) ?? [];
  const sum = totals(rows);
  const profiles = state?.profiles ?? [];
  const policy = state?.policy;
  const daily = totals(state?.rows.filter((r) => r.day === state.today) ?? []);
  const blocked =
    policy &&
    ((policy.dailyTokens !== null && daily.input + daily.output >= policy.dailyTokens) ||
      (policy.dailyUsd !== null && (daily.usd >= policy.dailyUsd || daily.unpriced > 0)));
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 overflow-auto p-5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-semibold">
          {bot.name} · {t("bot.usage")}
        </h2>
        <Button
          size="sm"
          variant="secondary"
          disabled={saving}
          onClick={() => reload((x) => x + 1)}
        >
          {t("learning.refresh")}
        </Button>
      </div>
      {error && <p role="alert">{t("studio.error")}</p>}
      {!!state?.staleProfiles.length && (
        <p role="alert">{t("studio.stale", { names: state.staleProfiles.join(", ") })}</p>
      )}
      {state && policy && (
        <>
          <div className="flex gap-2">
            <select
              className={botField}
              aria-label={t("studio.period")}
              value={span}
              onChange={(e) => setSpan(e.target.value)}
            >
              <option value="today">{state.today}</option>
              <option value="month">{t("studio.month")}</option>
            </select>
            <select
              className={botField}
              aria-label={t("library.memoryFilter")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">{t("library.everyScope")}</option>
              <option value="multi">{t("studio.multi")}</option>
              {bot.folders.map((f) => (
                <option value={f.id} key={f.id}>
                  {f.name} · {f.rootPath}
                </option>
              ))}
            </select>
          </div>
          <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted p-4 sm:grid-cols-4">
            {(
              [
                ["requests", sum.requests],
                ["input", sum.input],
                ["output", sum.output],
                ["usd", sum.unpriced ? t("studio.unknown") : "$" + sum.usd.toFixed(5)],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{t(`studio.${label}`)}</dt>
                <dd className="text-lg font-semibold tabular-nums">{value.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">
            {t("studio.estimates", { count: sum.estimated, unknown: sum.unpriced })}
          </p>
          {blocked && <p role="alert">{t("studio.blocked")}</p>}
          <div className="max-h-64 overflow-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="sticky top-0 bg-background">
                <tr>
                  {(["date", "model", "folder", "requests", "input", "output", "usd"] as const).map(
                    (label) => (
                      <th className="p-2" key={label}>
                        {t(`studio.${label}`)}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-t border-border">
                    <td className="p-2">{r.day}</td>
                    <td className="max-w-40 break-words p-2">
                      {r.profile} · {r.model} · {t(`studio.${r.kind}`)}
                    </td>
                    <td className="p-2">
                      {r.projectId
                        ? (bot.folders.find((f) => f.id === r.projectId)?.name ??
                          t("library.detached"))
                        : t("studio.multi")}
                    </td>
                    <td className="p-2">{r.requests}</td>
                    <td className="p-2">{r.input}</td>
                    <td className="p-2">{r.output}</td>
                    <td className="p-2">{r.unpriced ? "—" : r.usd.toFixed(6)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ResponseStats userId={userId} botId={bot.id} />
          <form
            key={policy.revision + state.profileRevision}
            className="space-y-3 border-t border-border pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const value = (k: string) => String(data.get(k) ?? "").trim();
              const rates = profiles.flatMap((p, i) => {
                const a = value("i" + i),
                  b = value("o" + i);
                return a || b
                  ? [{ profile: p.name, input: a ? Number(a) : NaN, output: b ? Number(b) : NaN }]
                  : [];
              });
              if (rates.some((r) => !Number.isFinite(r.input + r.output))) {
                setError(true);
                return;
              }
              const next: BotUsagePolicy = {
                revision: policy.revision,
                dailyTokens: value("tokens") ? Number(value("tokens")) : null,
                dailyUsd: value("usd") ? Number(value("usd")) : null,
                lightProfile: value("light") || null,
                rates,
              };
              setSaving(true);
              setSaved(false);
              setError(false);
              void rpc.botStudio
                .configure({
                  ...scope,
                  profileRevision: state.profileRevision,
                  policy: next,
                  confirm: true,
                })
                .then(
                  (v) => {
                    setState(v);
                    setSaved(true);
                  },
                  () => setError(true),
                )
                .finally(() => setSaving(false));
            }}
          >
            <h3 className="font-semibold">{t("studio.budget")}</h3>
            <p className="text-xs text-muted-foreground">{t("studio.limitHelp")}</p>
            <div className="grid grid-cols-2 gap-2">
              <label>
                {t("studio.dailyTokens")}
                <input
                  className={botField}
                  type="number"
                  min="1"
                  max="1000000000"
                  name="tokens"
                  defaultValue={policy.dailyTokens ?? ""}
                />
              </label>
              <label>
                {t("studio.dailyUsd")}
                <input
                  className={botField}
                  type="number"
                  step="any"
                  min="0.000001"
                  name="usd"
                  defaultValue={policy.dailyUsd ?? ""}
                />
              </label>
            </div>
            <label className="block">
              {t("studio.light")}
              <select className={botField} name="light" defaultValue={policy.lightProfile ?? ""}>
                <option value="">{t("studio.never")}</option>
                {profiles.map((p) => (
                  <option key={p.name} disabled={!p.hasApiKey} value={p.name}>
                    {p.name} · {p.modelId} · {p.baseUrl ?? p.provider}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-muted-foreground">{t("studio.routeHelp")}</p>
            <p>{t("studio.rates")}</p>
            {profiles.map((p, i) => {
              const rate = policy.rates.find((r) => r.profile === p.name);
              return (
                <div key={p.name} className="grid grid-cols-3 items-center gap-2">
                  <span className="break-all">{p.name}</span>
                  <input
                    className={botField}
                    type="number"
                    min="0"
                    step="any"
                    aria-label={p.name + " " + t("studio.input")}
                    placeholder={t("studio.input")}
                    name={"i" + i}
                    defaultValue={rate?.input ?? ""}
                  />
                  <input
                    className={botField}
                    type="number"
                    min="0"
                    step="any"
                    aria-label={p.name + " " + t("studio.output")}
                    placeholder={t("studio.output")}
                    name={"o" + i}
                    defaultValue={rate?.output ?? ""}
                  />
                </div>
              );
            })}
            <Button size="sm" disabled={saving} type="submit">
              {t("studio.save")}
            </Button>
            {saved && <p role="status">{t("studio.saved")}</p>}
          </form>
        </>
      )}
    </div>
  );
}

export function BotThreadSummary({
  bot,
  rpc,
  threadId,
  projectIds,
  onRun,
  resume,
}: Props & {
  threadId: string;
  projectIds: string[];
  onRun: (id: string) => void;
  resume: (prompt: string) => void;
}) {
  const t = useTranslations();
  const [summary, setSummary] = useState<BotSummary>();
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const ids = JSON.stringify(projectIds);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setFailed(false);
    setSummary(undefined);
    const timer = setTimeout(
      () =>
        void rpc.botStudio
          .summary({
            workspaceId: bot.workspaceId,
            botId: bot.id,
            threadId,
            projectIds: JSON.parse(ids),
            query,
          })
          .then(
            (value) => {
              if (current) setSummary(value);
            },
            () => {
              if (current) setFailed(true);
            },
          ),
      180,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [rpc, threadId, bot.id, bot.workspaceId, ids, query, open]);
  return (
    <details className="text-xs" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer">{t("studio.summary")}</summary>
      <div className="my-2 max-h-56 space-y-2 overflow-auto rounded-md border border-border p-3">
        <input
          type="search"
          value={query}
          maxLength={160}
          placeholder={t("studio.find")}
          aria-label={t("studio.find")}
          className={botField}
          onChange={(e) => setQuery(e.target.value)}
        />
        {failed ? (
          <p>{t("studio.error")}</p>
        ) : (
          summary && <p>{t("studio.recall", { count: summary.count })}</p>
        )}
        {summary?.notes.map((n) => (
          <article key={n.turnId} className="space-y-1 break-words border-t border-border pt-2">
            <strong>{n.question}</strong>
            <p>{n.answer}</p>
            <Button size="sm" variant="secondary" onClick={() => resume(n.question)}>
              {t("studio.resume")}
            </Button>
            {n.runId && (
              <Button size="sm" variant="ghost" onClick={() => onRun(n.runId!)}>
                {t("learning.view")}
              </Button>
            )}
          </article>
        ))}
      </div>
    </details>
  );
}

export function BotSuggestions({
  bot,
  rpc,
  onRun,
  open,
}: Props & { onRun: (id: string) => void; open: (id: string) => void }) {
  const t = useTranslations();
  const [items, setItems] = useState<Awaited<ReturnType<CoreRpcClient["botStudio"]["followUps"]>>>(
    [],
  );
  useEffect(() => {
    let live = true;
    const fetch = async () => {
      try {
        const list = await rpc.botStudio.followUps({ workspaceId: bot.workspaceId, botId: bot.id });
        if (live) setItems(list);
      } catch {
        if (live) setItems([]);
      }
    };
    void fetch();
    const timer = setInterval(() => void fetch(), 60000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [bot.id, bot.workspaceId, rpc]);
  if (!items.length) return null;
  return (
    <details className="mx-auto w-full max-w-3xl border-b border-border px-4 py-2 text-sm">
      <summary className="cursor-pointer">{t("studio.follow", { count: items.length })}</summary>
      <div className="max-h-40 overflow-auto">
        {items.map((item) => (
          <div key={item.kind + item.id}>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => (item.kind === "goal" ? open(item.id) : onRun(item.id))}
            >
              {t(`studio.${item.kind}`)} · {item.id} ·{" "}
              {new Date(item.updatedAt).toLocaleDateString()}
            </Button>
          </div>
        ))}
      </div>
    </details>
  );
}
