import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Badge, Button, Input, Notice, Select, Table, TableCell, TableHead } from "@kipivo/ui";
import { Icon, Pulse01Icon, TaskDone01Icon, UserGroupIcon } from "@kipivo/ui/icons";
import { Link } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";

const panels = ["overview", "accounts", "audit"] as const;
type Panel = (typeof panels)[number];
const panelIcons = { overview: Pulse01Icon, accounts: UserGroupIcon, audit: TaskDone01Icon };
const panelLabels = { overview: m.opsOverview, accounts: m.opsAccounts, audit: m.opsAudit };
const metricLabels = {
  day: m.opsMetricDay,
  month: m.opsMetricMonth,
  hosted: m.opsMetricHosted,
  charged: m.opsMetricCharged,
  local: m.opsMetricLocal,
  sandbox: m.opsMetricSandbox,
  webhooks: m.opsMetricWebhooks,
};
const modelLabels = {
  model: m.opsModelModel,
  count: m.opsModelCount,
  failed: m.opsModelFailed,
  p95: m.opsModelP95,
};
type Account = {
  id: string;
  email: string;
  workspaceId: string;
  online: number;
  plan: string | null;
  credits: number;
  frozenAt: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  failed: number;
  completed: number;
};
type Audit = {
  id: string;
  action: string;
  actorEmail: string;
  targetKind: string;
  targetId: string;
  reason: string;
  createdAt: string;
};
type Overview = {
  daily?: { input: number; output: number };
  monthly?: { input: number; output: number };
  hosted: number;
  charged: number;
  online: { local: number; sandbox: number };
  webhookFailures: number;
  models: { provider: string; model: string; count: number; failed: number; p95: number }[];
  rateLimits: { route: string; limited: number }[];
};
const actions = [
  "freeze",
  "unfreeze",
  "grant_credits",
  "debit_credits",
  "cancel_run",
  "pause_routine",
] as const;
type Action = (typeof actions)[number];
const actionLabels = {
  freeze: m.opsFreeze,
  unfreeze: m.opsUnfreeze,
  grant_credits: m.opsGrantCredits,
  debit_credits: m.opsDebitCredits,
  cancel_run: m.opsCancelRun,
  pause_routine: m.opsPauseRoutine,
} satisfies Record<Action, typeof m.opsFreeze>;

async function ops<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch("/api/ops/" + path, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
  });
  if (!response.ok) throw new Error("Operations request failed");
  return response.json() as Promise<T>;
}

export function OpsDashboard({ panel }: { panel: Panel }) {
  const { t } = useLocale();
  return (
    <>
      <nav
        aria-label={t(m.opsTitle)}
        className="flex flex-wrap gap-1.5 rounded-panel border border-sidebar-border bg-sidebar p-1.5"
      >
        {panels.map((key) => (
          <Link
            key={key}
            to="/ops/$panel"
            params={{ panel: key }}
            aria-current={panel === key ? "page" : undefined}
            className="inline-flex min-h-9 items-center gap-2 rounded-control px-3 text-sm font-medium text-sidebar-foreground hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-sidebar-ring aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-primary"
          >
            <Icon icon={panelIcons[key]} size={17} aria-hidden />
            {t(panelLabels[key])}
          </Link>
        ))}
      </nav>
      {panel === "overview" && <Platform />}
      {panel === "accounts" && <Accounts />}
      {panel === "audit" && <AuditList />}
    </>
  );
}

const panelClass = "grid min-w-0 gap-4 rounded-panel border border-border bg-card p-4 sm:p-5";

function Platform() {
  const { locale, t } = useLocale();
  const [data, setData] = useState<Overview>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void ops<Overview>("overview", { signal: abort.signal })
      .then(setData)
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, []);
  if (failed) return <Notice>{t(m.settingsFailed)}</Notice>;
  if (!data) return <p role="status">{t(m.opsLoading)}</p>;
  const utcTokens = (source: Overview["daily"]) => (source?.input ?? 0) + (source?.output ?? 0);
  const values = {
    day: utcTokens(data.daily),
    month: utcTokens(data.monthly),
    hosted: data.hosted / 100_000_000,
    charged: data.charged / 100_000_000,
    local: data.online.local,
    sandbox: data.online.sandbox,
    webhooks: data.webhookFailures,
  };
  return (
    <>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-border bg-border md:grid-cols-4">
        {(Object.keys(values) as (keyof typeof values)[]).map((key) => (
          <div
            key={key}
            className="grid min-w-0 content-start gap-2 bg-card p-3 last:col-span-2 sm:p-4"
          >
            <dt className="text-sm text-muted-foreground">{t(metricLabels[key])}</dt>
            <dd className="text-2xl leading-tight font-semibold wrap-anywhere tracking-tight tabular-nums sm:text-3xl">
              {values[key].toLocaleString(locale)}
            </dd>
          </div>
        ))}
      </dl>
      <section className={panelClass}>
        <h2 className="font-semibold">{t(m.opsModels)}</h2>
        <div className="min-w-0 overflow-hidden rounded-control border border-border">
          <Table className="table-fixed">
            <thead>
              <tr>
                {(["model", "count", "failed", "p95"] as const).map((key) => (
                  <TableHead key={key} className="px-2 wrap-anywhere sm:px-4">
                    {t(modelLabels[key])}
                  </TableHead>
                ))}
              </tr>
            </thead>
            <tbody>
              {!data.models.length && (
                <tr>
                  <TableCell colSpan={4} className="text-muted-foreground">
                    {t(m.opsNoModelRequests)}
                  </TableCell>
                </tr>
              )}
              {data.models.map((model) => (
                <tr key={JSON.stringify([model.provider, model.model])}>
                  <th
                    scope="row"
                    className="border-b border-border px-2 py-3 text-left font-medium wrap-anywhere sm:px-4"
                  >
                    {model.provider} / {model.model}
                  </th>
                  <TableCell className="px-2 wrap-anywhere tabular-nums sm:px-4">
                    {model.count}
                  </TableCell>
                  <TableCell className="px-2 wrap-anywhere tabular-nums sm:px-4">
                    {((100 * model.failed) / Math.max(1, model.count)).toFixed(1)}%
                  </TableCell>
                  <TableCell className="px-2 wrap-anywhere tabular-nums sm:px-4">
                    {model.p95.toFixed(0)} ms
                  </TableCell>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </section>
      <section className={panelClass}>
        <h2 className="font-semibold">{t(m.opsRatelimits)}</h2>
        {!data.rateLimits.length && (
          <p className="text-sm text-muted-foreground">{t(m.opsNoRateLimits)}</p>
        )}
        <dl className="divide-y divide-border rounded-control border border-border empty:hidden">
          {data.rateLimits.map(({ route, limited }) => (
            <div key={route} className="flex items-baseline justify-between gap-4 px-3 py-2.5">
              <dt className="min-w-0 font-mono text-xs wrap-anywhere">{route}</dt>
              <dd className="font-mono text-sm tabular-nums">{limited.toLocaleString(locale)}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}

function Accounts() {
  const { locale, t } = useLocale();
  const [data, setData] = useState<Account[]>([]);
  const [status, setStatus] = useState<"failed" | "saved" | "">("");
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<Action>("freeze");
  const [id, setId] = useState("");
  const [search, setSearch] = useState("");
  const refresh = (term: string) =>
    ops<Account[]>("accounts?" + new URLSearchParams({ search: term })).then(setData);
  async function perform(work: () => Promise<unknown>) {
    setBusy(true);
    setStatus("");
    try {
      await work();
    } catch {
      setStatus("failed");
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const microcents = form.has("microcents") ? Number(form.get("microcents")) : undefined;
    void perform(async () => {
      await ops("actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          targetId: id.trim(),
          reason: form.get("reason"),
          microcents,
        }),
      });
      if (search) await refresh(search);
      setStatus("saved");
    });
  }
  return (
    <>
      <form
        className={panelClass}
        onSubmit={(event) => {
          event.preventDefault();
          void perform(() => refresh(search));
        }}
      >
        <label className="grid gap-2 text-sm font-medium">
          {t(m.opsLookup)}
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            required
            maxLength={254}
          />
        </label>
        <Button className="justify-self-start" disabled={busy}>
          {t(m.opsSearch)}
        </Button>
      </form>
      {data.map((row) => (
        <article key={`${row.id}:${row.workspaceId}`} className={panelClass}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="min-w-0 font-semibold wrap-anywhere">{row.email}</h2>
            <Badge tone={row.frozenAt ? "warning" : "positive"} dot>
              {t(row.frozenAt ? m.opsFrozen : m.opsActive)}
            </Badge>
          </div>
          <dl className="grid min-w-0 gap-2 text-sm wrap-anywhere tabular-nums">
            <div>
              {t(m.opsUserId)} <code>{row.id}</code>
            </div>
            <div>
              {t(m.opsWorkspaceId)} <code>{row.workspaceId}</code>
            </div>
            <div>
              {t(m.opsCreated)} {new Date(row.createdAt).toLocaleString(locale)}
            </div>
            <div>
              {t(m.opsLastActive)}{" "}
              {row.lastActiveAt ? new Date(row.lastActiveAt).toLocaleString(locale) : "–"}
            </div>
            <div>
              {t(m.opsPlan)} {row.plan ?? "–"} · {t(m.billingRuns)} {row.online}
            </div>
            <div>
              {t(m.opsBalance)} {(row.credits / 100_000_000).toLocaleString(locale)} ·{" "}
              {t(m.opsModelFailed)} {((100 * row.failed) / Math.max(1, row.completed)).toFixed(1)}%
            </div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setId(row.id);
                setAction(row.frozenAt ? "unfreeze" : "freeze");
              }}
            >
              {t(row.frozenAt ? m.opsUnfreeze : m.opsFreeze)}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setId(row.workspaceId);
                setAction("grant_credits");
              }}
            >
              {t(m.opsGrantCredits)}
            </Button>
          </div>
        </article>
      ))}
      <form className={panelClass} onSubmit={submit}>
        <Select
          label={t(m.opsAction)}
          value={action}
          items={actions.map((value) => ({ value, label: t(actionLabels[value]) }))}
          onValueChange={setAction}
        />
        <label className="grid gap-1">
          {t(m.opsTarget)}{" "}
          <Input value={id} onChange={(event) => setId(event.target.value)} required />
        </label>
        {(action === "grant_credits" || action === "debit_credits") && (
          <label className="grid gap-1">
            {t(m.opsAmount)} <Input name="microcents" type="number" min={1} step={1} required />
          </label>
        )}
        <label className="grid gap-1">
          {t(m.opsReason)}
          <textarea
            name="reason"
            required
            maxLength={500}
            className="min-h-20 rounded-control border border-border bg-card p-2"
          />
        </label>
        <Button className="justify-self-start" disabled={busy}>
          {t(m.opsSubmit)}
        </Button>
      </form>
      {status && <Notice>{t(status === "saved" ? m.opsSaved : m.settingsFailed)}</Notice>}
    </>
  );
}

function AuditList() {
  const { locale, t } = useLocale();
  const [entries, setEntries] = useState<Audit[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void ops<Audit[]>("audit", { signal: abort.signal })
      .then(setEntries)
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, []);
  return (
    <section className={panelClass}>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const query = new URLSearchParams();
          for (const [key, value] of new FormData(event.currentTarget)) {
            if (typeof value !== "string" || !value.trim()) continue;
            query.set(
              key,
              key === "from" || key === "to" ? new Date(value).toISOString() : value.trim(),
            );
          }
          setFailed(false);
          void ops<Audit[]>("audit?" + query)
            .then(setEntries)
            .catch(() => setFailed(true));
        }}
      >
        <label className="grid gap-1">
          {t(m.opsActor)} <Input name="actor" />
        </label>
        <label className="grid gap-1">
          {t(m.opsTarget)} <Input name="target" />
        </label>
        <label className="grid gap-1">
          {t(m.opsFrom)} <Input name="from" type="datetime-local" />
        </label>
        <label className="grid gap-1">
          {t(m.opsTo)} <Input name="to" type="datetime-local" />
        </label>
        <Button>{t(m.opsSearch)}</Button>
      </form>
      {failed && <Notice>{t(m.settingsFailed)}</Notice>}
      <ul className="divide-y divide-border">
        {entries.map((entry) => (
          <li className="grid min-w-0 gap-1 py-3 text-sm wrap-anywhere tabular-nums" key={entry.id}>
            <span>
              {new Date(entry.createdAt).toLocaleString(locale)} · {entry.actorEmail}
            </span>
            <span>
              {t(actionLabels[entry.action as Action])} · <code>{entry.targetId}</code>
            </span>
            <span className="whitespace-pre-wrap break-words">{entry.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
