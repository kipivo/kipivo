import { useLocale } from "@kipivo/i18n";
import { translate } from "@kipivo/i18n/copy";
import { opsNoModelRequests, opsNoRateLimits } from "@kipivo/i18n/messages";
import { Badge, Button, Input, Notice, Select, Table, TableCell, TableHead } from "@kipivo/ui";
import { Icon, Pulse01Icon, TaskDone01Icon, UserGroupIcon } from "@kipivo/ui/icons";
import { Link } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";

const panels = ["overview", "accounts", "audit"] as const;
type Panel = (typeof panels)[number];
const panelIcons = { overview: Pulse01Icon, accounts: UserGroupIcon, audit: TaskDone01Icon };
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
  const locale = useLocale();
  return (
    <>
      <nav
        aria-label={translate(locale, "ops.title")}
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
            {translate(locale, `ops.${key}`)}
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
  const locale = useLocale();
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
  if (failed) return <Notice>{translate(locale, "settings.failed")}</Notice>;
  if (!data) return <p role="status">{translate(locale, "ops.loading")}</p>;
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
            <dt className="text-sm text-muted-foreground">
              {translate(locale, `ops.metric.${key}`)}
            </dt>
            <dd className="text-2xl leading-tight font-semibold wrap-anywhere tracking-tight tabular-nums sm:text-3xl">
              {values[key].toLocaleString(locale)}
            </dd>
          </div>
        ))}
      </dl>
      <section className={panelClass}>
        <h2 className="font-semibold">{translate(locale, "ops.models")}</h2>
        <div className="min-w-0 overflow-hidden rounded-control border border-border">
          <Table className="table-fixed">
            <thead>
              <tr>
                {(["model", "count", "failed", "p95"] as const).map((key) => (
                  <TableHead key={key} className="px-2 wrap-anywhere sm:px-4">
                    {translate(locale, `ops.model.${key}`)}
                  </TableHead>
                ))}
              </tr>
            </thead>
            <tbody>
              {!data.models.length && (
                <tr>
                  <TableCell colSpan={4} className="text-muted-foreground">
                    {opsNoModelRequests({}, { locale })}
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
        <h2 className="font-semibold">{translate(locale, "ops.ratelimits")}</h2>
        {!data.rateLimits.length && (
          <p className="text-sm text-muted-foreground">{opsNoRateLimits({}, { locale })}</p>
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
  const locale = useLocale();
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
          {translate(locale, "ops.lookup")}
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            required
            maxLength={254}
          />
        </label>
        <Button className="justify-self-start" disabled={busy}>
          {translate(locale, "ops.search")}
        </Button>
      </form>
      {data.map((row) => (
        <article key={`${row.id}:${row.workspaceId}`} className={panelClass}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="min-w-0 font-semibold wrap-anywhere">{row.email}</h2>
            <Badge tone={row.frozenAt ? "warning" : "positive"} dot>
              {translate(locale, row.frozenAt ? "ops.frozen" : "ops.active")}
            </Badge>
          </div>
          <dl className="grid min-w-0 gap-2 text-sm wrap-anywhere tabular-nums">
            <div>
              {translate(locale, "ops.userId")} <code>{row.id}</code>
            </div>
            <div>
              {translate(locale, "ops.workspaceId")} <code>{row.workspaceId}</code>
            </div>
            <div>
              {translate(locale, "ops.created")} {new Date(row.createdAt).toLocaleString(locale)}
            </div>
            <div>
              {translate(locale, "ops.lastActive")}{" "}
              {row.lastActiveAt ? new Date(row.lastActiveAt).toLocaleString(locale) : "–"}
            </div>
            <div>
              {translate(locale, "ops.plan")} {row.plan ?? "–"} ·{" "}
              {translate(locale, "billing.runs")} {row.online}
            </div>
            <div>
              {translate(locale, "ops.balance")}{" "}
              {(row.credits / 100_000_000).toLocaleString(locale)} ·{" "}
              {translate(locale, "ops.model.failed")}{" "}
              {((100 * row.failed) / Math.max(1, row.completed)).toFixed(1)}%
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
              {translate(locale, row.frozenAt ? "ops.unfreeze" : "ops.freeze")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setId(row.workspaceId);
                setAction("grant_credits");
              }}
            >
              {translate(locale, "ops.grant_credits")}
            </Button>
          </div>
        </article>
      ))}
      <form className={panelClass} onSubmit={submit}>
        <Select
          label={translate(locale, "ops.action")}
          value={action}
          items={actions.map((value) => ({ value, label: translate(locale, `ops.${value}`) }))}
          onValueChange={setAction}
        />
        <label className="grid gap-1">
          {translate(locale, "ops.target")}{" "}
          <Input value={id} onChange={(event) => setId(event.target.value)} required />
        </label>
        {(action === "grant_credits" || action === "debit_credits") && (
          <label className="grid gap-1">
            {translate(locale, "ops.amount")}{" "}
            <Input name="microcents" type="number" min={1} step={1} required />
          </label>
        )}
        <label className="grid gap-1">
          {translate(locale, "ops.reason")}
          <textarea
            name="reason"
            required
            maxLength={500}
            className="min-h-20 rounded-control border border-border bg-card p-2"
          />
        </label>
        <Button className="justify-self-start" disabled={busy}>
          {translate(locale, "ops.submit")}
        </Button>
      </form>
      {status && (
        <Notice>{translate(locale, status === "saved" ? "ops.saved" : "settings.failed")}</Notice>
      )}
    </>
  );
}

function AuditList() {
  const locale = useLocale();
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
          {translate(locale, "ops.actor")} <Input name="actor" />
        </label>
        <label className="grid gap-1">
          {translate(locale, "ops.target")} <Input name="target" />
        </label>
        <label className="grid gap-1">
          {translate(locale, "ops.from")} <Input name="from" type="datetime-local" />
        </label>
        <label className="grid gap-1">
          {translate(locale, "ops.to")} <Input name="to" type="datetime-local" />
        </label>
        <Button>{translate(locale, "ops.search")}</Button>
      </form>
      {failed && <Notice>{translate(locale, "settings.failed")}</Notice>}
      <ul className="divide-y divide-border">
        {entries.map((entry) => (
          <li className="grid min-w-0 gap-1 py-3 text-sm wrap-anywhere tabular-nums" key={entry.id}>
            <span>
              {new Date(entry.createdAt).toLocaleString(locale)} · {entry.actorEmail}
            </span>
            <span>
              {translate(locale, `ops.${entry.action as Action}`)} · <code>{entry.targetId}</code>
            </span>
            <span className="whitespace-pre-wrap break-words">{entry.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
