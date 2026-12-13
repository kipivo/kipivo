import type { useBotActivity } from "./use-bot-activity";
import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CoreRpcClient } from "@kipivo/client";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import type { BotDesk, BotDeskEvent, RunStatus, BotJob } from "@kipivo/protocol/domain";
import { Button, Badge } from "@kipivo/ui/web";
import type { BotDestination } from "./bot-quick-access";
import { sections, taskBrief } from "../../lib/bot-workbench";
import { TaskResult } from "./bot-workbench-result";

type Props = {
  activity: ReturnType<typeof useBotActivity>;
  rpc: CoreRpcClient;
  userId: string;
  onOpen: (link: BotDestination) => void;
  onRun: (workspaceId: string, runId: string) => void;
  onChat: () => void;
  onSettings: () => void;
  onBots: () => void;
  onReconnect: () => void;
};
type NativeStatus = { running: boolean; keepRunningOnWindowClose: boolean };
type Profile = Awaited<ReturnType<CoreRpcClient["providers"]["list"]>>[number];
const field = "max-w-52 rounded-md border border-border bg-background px-2 py-1.5 text-sm";

export function BotWorkbench({
  activity,
  rpc,
  userId,
  onOpen,
  onChat,
  onSettings,
  onBots,
  onRun,
  onReconnect,
}: Props) {
  const t = useTranslations();
  const { locale } = useLocale();
  const { data, error, refresh, reload } = activity;
  const [tab, setTab] = useState<"today" | "results" | "health" | "center">("today");
  const [bot, setBot] = useState("");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string>();
  const selected = data?.bots.find((b) => b.botId === bot);
  const focus = selected ?? (data?.bots.length === 1 ? data.bots[0] : undefined);
  const filtered = data?.events.filter((e) => !bot || e.botId === bot) ?? [];
  const rows = sections(filtered);
  const brief = taskBrief(filtered);
  const summary = t("desk.brief", {
    working: brief.working.length,
    attention: brief.attention.length,
    finished: brief.finished.length,
  });
  const label = (item: BotDeskEvent) => {
    const owner = data?.bots.find((b) => b.botId === item.botId);
    return [owner?.name, owner?.folders.find((f) => f.id === item.projectId)?.name]
      .filter(Boolean)
      .join(" / ");
  };
  const status = (item: BotDeskEvent) =>
    item.kind === "run"
      ? item.state === "denied"
        ? t("desk.denied")
        : t(`status.${item.state as RunStatus}`)
      : item.kind === "jobs"
        ? t(`jobs.status.${item.state as BotJob["status"]}`)
        : t(`desk.${item.kind}`);
  const when = (iso: string) =>
    new Date(iso).toLocaleString(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const results = rows.results.filter((e) =>
    [e.title, e.id, label(e), status(e)]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const active = results.find((e) => e.id === selection) ?? results[0];
  const open = (item: BotDeskEvent) => {
    if (item.kind === "run" && !item.active) {
      setTab("results");
      setQuery("");
      setSelection(item.id);
      return;
    }
    if (item.runId) {
      onRun(item.workspaceId, item.runId);
      return;
    }
    onOpen({
      id: crypto.randomUUID(),
      workspaceId: item.workspaceId,
      botId: item.botId,
      projectId: item.projectId,
      threadId: item.threadId,
      goalId: item.kind === "jobs" ? item.id : undefined,
      tab:
        item.kind === "report"
          ? "plans"
          : item.kind === "run" || item.kind === "approval"
            ? undefined
            : item.kind,
    });
  };
  function row(item: BotDeskEvent) {
    const warning =
      item.kind === "approval" ||
      item.state === "denied" ||
      item.state === "failed" ||
      item.state === "blocked" ||
      item.check === "failed";
    return (
      <button
        className="flex w-full items-start gap-2 border-b border-border/70 px-2 py-3 text-left last:border-b-0 hover:bg-muted/60 focus-visible:outline-primary aria-current:bg-muted"
        type="button"
        aria-current={tab === "results" && item.id === active?.id}
        key={item.kind + item.id}
        onClick={() => open(item)}
      >
        <span
          className={`mt-1.5 size-2 shrink-0 rounded-full ${warning ? "bg-amber-500" : item.active ? "bg-blue-500" : item.state === "succeeded" || item.state === "merged" ? "bg-emerald-600" : "bg-muted-foreground/50"}`}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.title || label(item) || item.id}</span>
          <span className="mt-1 block truncate text-xs text-muted-foreground">
            {item.title ? label(item) + " · " : ""}
            {status(item)}
            {item.check && item.check !== "unconfigured"
              ? " · " +
                t("desk.checkLabel") +
                " " +
                t(`status.${item.check as "passed" | "failed" | "running"}`)
              : ""}
          </span>
          {tab === "results" && (
            <span className="text-xs text-muted-foreground">{when(item.at)}</span>
          )}
        </span>
        {tab !== "results" && (
          <time className="text-xs text-muted-foreground" dateTime={item.at}>
            {item.kind === "approval" && t("desk.due") + " "}
            {when(item.at)}
          </time>
        )}
      </button>
    );
  }
  return (
    <section className="min-w-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card px-5 py-4 text-sm">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <nav className="flex flex-wrap gap-1">
            {(["today", "center", "results", "health"] as const).map((key) => (
              <Button
                key={key}
                variant={tab === key ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={tab === key}
                onClick={() => {
                  setQuery("");
                  setTab(key);
                }}
              >
                {t(`desk.${key}`)}
              </Button>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            {tab !== "health" && (
              <select
                aria-label={t("desk.choose")}
                value={selected?.botId ?? ""}
                className={field}
                onChange={(e) => setBot(e.target.value)}
              >
                <option value="">{t("desk.all")}</option>
                {data?.bots.map((b) => (
                  <option key={b.botId} value={b.botId}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                reload();
                if (error) onReconnect();
              }}
            >
              {t("desk.refresh")}
            </Button>
            <Button size="sm" onClick={onChat}>
              {t("desk.chat")}
            </Button>
          </div>
        </header>
        {error ? <p role="alert">{t("desk.failed")}</p> : !data ? <p>{t("bot.wait")}</p> : null}
        {data && (tab === "today" || tab === "center") && (
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-muted/25 px-4 py-3 text-left hover:bg-muted"
            onClick={() => setTab("center")}
          >
            <span role="status" className="text-sm font-medium">
              {summary}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {tab === "today" ? t("desk.center") + " →" : t("desk.localBrief")}
            </span>
          </button>
        )}
        {data && (tab === "today" || tab === "center") && (
          <section className="space-y-2">
            <details className="rounded-lg border border-border p-3 text-xs">
              <summary className="cursor-pointer font-medium">
                {t("preview.daily")} · {activity.daily.time || t("preview.off")}
              </summary>
              <p className="my-2">{activity.daily.brief}</p>
              <p className="my-2 text-muted-foreground">{t("preview.dailyHelp")}</p>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={!!activity.daily.time}
                  onChange={(e) => void activity.daily.enable(e.target.checked ? "18:00" : "")}
                />
                {t("preview.notify")}
              </label>
              {activity.daily.time && (
                <input
                  type="time"
                  className="ml-2 border border-border rounded p-1"
                  aria-label={t("preview.daily")}
                  value={activity.daily.time}
                  onChange={(e) => {
                    if (e.target.value) void activity.daily.enable(e.target.value);
                  }}
                />
              )}
              {activity.daily.failed && <p role="alert">{t("preview.noticeError")}</p>}
              <p className="my-2 font-medium">{t("preview.muted")}</p>
              {data.bots.flatMap((b) =>
                b.folders
                  .filter((f) => f.valid)
                  .map((f) => (
                    <label className="flex items-center gap-2 py-1" key={f.id}>
                      <input
                        type="checkbox"
                        checked={activity.daily.muted.includes(f.id)}
                        onChange={() => activity.daily.toggle(f.id)}
                      />
                      {b.name} / {f.name}
                    </label>
                  )),
              )}
            </details>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={activity.watch}
                onChange={(e) => activity.setWatch(e.target.checked)}
              />
              {t("desk.watch")}
            </label>
            {activity.watch && (
              <p className="text-xs text-muted-foreground">{t("desk.watchHelp")}</p>
            )}
            {activity.watch &&
              activity.projects
                .filter((item) => !bot || item.botId === bot)
                .map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center gap-2 rounded-md bg-muted/40 px-3 py-2"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {item.name} ·{" "}
                      {item.revision
                        ? t(item.source === "git" ? "desk.headChanged" : "desk.folderChanged")
                        : t("desk.unreadable")}
                    </span>
                    {item.revision && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => activity.ack(item.key, item.revision!)}
                      >
                        {t("desk.ack")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        onOpen({
                          id: crypto.randomUUID(),
                          workspaceId: item.workspaceId,
                          botId: item.botId,
                          projectId: item.id,
                          tab: "folders",
                        })
                      }
                    >
                      {t("bot.folders")}
                    </Button>
                  </div>
                ))}
          </section>
        )}
        {tab === "center" && data && (
          <>
            <input
              type="search"
              value={query}
              placeholder={t("desk.search")}
              aria-label={t("desk.search")}
              className={field + " w-full max-w-sm"}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="grid gap-6 lg:grid-cols-3">
              {(["attention", "working", "finished"] as const).map((key) => {
                const items = brief[key].filter((item) =>
                  [item.id, item.title, status(item), label(item)]
                    .join(" ")
                    .toLowerCase()
                    .includes(query.trim().toLowerCase()),
                );
                return (
                  <div key={key} className="min-w-0">
                    <Feed title={t(`desk.${key}`)} empty={t("desk.empty")} items={items.map(row)} />
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">{t("desk.briefHelp")}</p>
          </>
        )}
        {tab === "today" && data && (
          <>
            <div className="flex items-center justify-between gap-2">
              <h1 className="text-xl font-semibold tracking-tight">
                {new Date().toLocaleDateString(locale, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
              </h1>
              <div className="flex items-center gap-1" role="group" aria-label={t("desk.actions")}>
                {focus &&
                  (["jobs", "plans", "automations"] as const).map((key) => (
                    <Button
                      size="sm"
                      variant="ghost"
                      key={key}
                      onClick={() =>
                        onOpen({
                          id: crypto.randomUUID(),
                          workspaceId: focus.workspaceId,
                          botId: focus.botId,
                          tab: key,
                        })
                      }
                    >
                      {t(`desk.${key}`)}
                    </Button>
                  ))}
                <Button variant="secondary" size="sm" onClick={onBots}>
                  {t("bot.title")}
                </Button>
                <Button variant="ghost" size="sm" onClick={onSettings}>
                  {t("cockpit.settings")}
                </Button>
              </div>
            </div>
            <div className="grid gap-7 md:grid-cols-2">
              <Feed
                title={t("desk.approval")}
                empty={t("desk.noApprovals")}
                items={rows.approvals.map(row)}
              />
              <Feed title={t("desk.todos")} empty={t("desk.noTodos")} items={rows.todos.map(row)} />
              <Feed
                title={t("desk.recent")}
                empty={t("desk.noRuns")}
                items={rows.results.slice(0, 5).map(row)}
                extra={
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setQuery("");
                      setTab("results");
                    }}
                  >
                    {t("desk.viewAll")} →
                  </Button>
                }
              />
              <Feed
                title={t("desk.activity")}
                empty={t("desk.noActivity")}
                items={rows.activity.map(row)}
              />
            </div>
          </>
        )}
        {tab === "results" && data && (
          <div className="grid gap-6 md:grid-cols-[minmax(14rem,28%)_1fr]">
            <aside className="min-w-0 space-y-2 border-r border-border pr-4">
              <input
                className={field + " w-full max-w-none"}
                type="search"
                placeholder={t("desk.search")}
                aria-label={t("desk.search")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="max-h-[65vh] overflow-y-auto">{results.map(row)}</div>
            </aside>
            {active ? (
              <TaskResult
                key={JSON.stringify([active.id, active.at, refresh])}
                event={active}
                onFollow={(threadId) =>
                  onOpen({
                    id: crypto.randomUUID(),
                    botId: active.botId,
                    workspaceId: active.workspaceId,
                    projectId: active.projectId,
                    threadId,
                    followRun: active.id,
                  })
                }
                caption={label(active) + " · " + status(active)}
                rpc={rpc}
                userId={userId}
                onRun={() => onRun(active.workspaceId, active.id)}
              />
            ) : (
              <p>{t("desk.empty")}</p>
            )}
          </div>
        )}
        {tab === "health" && (
          <Health key={refresh} data={data} rpc={rpc} onSettings={onSettings} onOpen={onOpen} />
        )}
      </div>
    </section>
  );
}
function Feed({
  title,
  items,
  empty,
  extra,
}: {
  title: string;
  items: ReactNode[];
  empty: string;
  extra?: ReactNode;
}) {
  const [count, setCount] = useState(5);
  const t = useTranslations();
  return (
    <section className="min-w-0">
      <div className="flex min-h-9 items-center gap-2 border-b border-border pb-2">
        <h2 className="flex-1 font-semibold">
          {title}
          {!extra && (
            <span className="ml-2 font-normal tabular-nums text-muted-foreground">
              {items.length}
            </span>
          )}
        </h2>
        {extra}
      </div>
      {items.length ? items.slice(0, count) : <p className="py-5 text-muted-foreground">{empty}</p>}
      {items.length > count && (
        <Button variant="ghost" size="sm" onClick={() => setCount(count + 10)}>
          {t("desk.more")}
        </Button>
      )}
    </section>
  );
}
function Health({
  data,
  rpc,
  onSettings,
  onOpen,
}: Pick<Props, "rpc" | "onOpen" | "onSettings"> & { data?: BotDesk }) {
  const t = useTranslations();
  const [service, setService] = useState<NativeStatus>();
  const [runner, setRunner] = useState(false);
  const [login, setLogin] = useState<string>();
  const [applying, setApplying] = useState(false);
  const [loginError, setLoginError] = useState(false);
  async function setLoginItem(enabled?: boolean) {
    setApplying(true);
    setLoginError(false);
    try {
      const status = await invoke<string>("kipivo_login_item", { enabled: enabled ?? null });
      setLogin(status);
      if (enabled !== undefined && status === "unavailable") setLoginError(true);
    } catch {
      setLoginError(true);
    } finally {
      setApplying(false);
    }
  }
  const [shortcut, setShortcut] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>();
  const [tests, setTests] = useState<Record<string, "pass" | "bad" | "testing">>({});
  const [notice, setNotice] = useState<boolean>();
  useEffect(() => {
    void setLoginItem();
    void invoke<NativeStatus>("kipivo_daemon_status")
      .then(setService)
      .catch(() => {});
    void invoke<boolean>("kipivo_shortcut_available")
      .then(setShortcut)
      .catch(() => {});
    void rpc
      .health()
      .then((r) => setRunner(r.runnerConnected))
      .catch(() => {});
    void rpc.providers
      .list()
      .then(setProfiles)
      .catch(() => setProfiles([]));
  }, [rpc]);
  function line(label: string, ok: boolean, other?: ReactNode, reason?: string) {
    return (
      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-border/60 py-2">
        <span className="min-w-0 flex-1 break-words">{label}</span>
        <Badge tone={ok ? "success" : "neutral"} dot>
          {ok ? t("desk.ready") : (reason ?? t("desk.issue"))}
        </Badge>
        {other}
      </div>
    );
  }
  async function test(name: string) {
    setTests((prev) => ({ ...prev, [name]: "testing" }));
    const ok = await rpc.providers
      .test({ profileName: name })
      .then((v) => v.ok)
      .catch(() => false);
    setTests((prev) => ({ ...prev, [name]: ok ? "pass" : "bad" }));
  }
  async function notify() {
    try {
      if (
        typeof Notification === "undefined" ||
        (await Notification.requestPermission()) !== "granted"
      )
        throw Error();
      if ("__TAURI_INTERNALS__" in window)
        await invoke("plugin:notification|notify", { options: { title: t("desk.notice") } });
      else new Notification(t("desk.notice"));
      setNotice(true);
    } catch {
      setNotice(false);
    }
  }
  const shortcutLabel = navigator.platform.includes("Mac") ? "⌘ ⇧ Space" : "Ctrl Shift Space";
  return (
    <div className="space-y-6">
      <section>
        <h2 className="font-semibold">{t("desk.health")}</h2>
        {line(t("desk.service"), !!data && !!service?.running)}
        {line(t("desk.runner"), runner)}
        {line(t("desk.background"), !!data?.background)}
        {login &&
          login !== "unsupported" &&
          line(
            t("preview.autostart"),
            login === "enabled",
            <input
              aria-label={t("preview.autostart")}
              type="checkbox"
              checked={login === "enabled" || login === "approval"}
              disabled={applying}
              onChange={(e) => void setLoginItem(e.target.checked)}
            />,
            login === "approval"
              ? t("preview.loginApproval")
              : login === "off"
                ? t("preview.off")
                : t("preview.loginUnavailable"),
          )}
        {loginError && <p role="alert">{t("preview.loginError")}</p>}
        {line(
          t("desk.keep"),
          !!service?.keepRunningOnWindowClose,
          <input
            type="checkbox"
            aria-label={t("desk.keep")}
            checked={!!service?.keepRunningOnWindowClose}
            disabled={!service}
            onChange={(e) => {
              const keepAlive = e.target.checked;
              void invoke("kipivo_set_keep_alive", { keepAlive })
                .then(() =>
                  setService((prev) => prev && { ...prev, keepRunningOnWindowClose: keepAlive }),
                )
                .catch(() => {});
            }}
          />,
        )}
        {line(
          t("desk.shortcut") + " · " + shortcutLabel,
          shortcut,
          undefined,
          t("desk.shortcutMissing"),
        )}
        {line(
          t("desk.notices"),
          notice ?? (typeof Notification !== "undefined" && Notification.permission === "granted"),
          <Button size="sm" variant="secondary" onClick={() => void notify()}>
            {t("desk.testNotice")}
          </Button>,
        )}
      </section>
      <section>
        <div className="flex justify-between gap-2">
          <h2 className="font-semibold">{t("desk.models")}</h2>
          <Button variant="secondary" size="sm" onClick={onSettings}>
            {t("cockpit.settings")}
          </Button>
        </div>
        <p className="pb-2 text-xs text-muted-foreground">{t("desk.testHint")}</p>
        {!profiles && <p>{t("bot.wait")}</p>}
        {profiles?.map((p) => (
          <div key={p.name}>
            {line(
              p.name + " · " + p.provider + " / " + p.modelId,
              p.hasApiKey,
              <>
                {tests[p.name] && <span role="status">{t(`desk.${tests[p.name]!}`)}</span>}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!p.hasApiKey || tests[p.name] === "testing"}
                  onClick={() => void test(p.name)}
                >
                  {t("desk.check")}
                </Button>
              </>,
              t("desk.keyMissing"),
            )}
          </div>
        ))}
        {profiles &&
          data?.bots
            .filter((b) => !profiles.some((p) => b.modelProfile === p.name))
            .map((b) => (
              <div key={b.botId}>
                {line(b.name + " · " + b.modelProfile, false, undefined, t("desk.modelMissing"))}
              </div>
            ))}
      </section>
      <section>
        <h2 className="font-semibold">{t("desk.folder")}</h2>
        {!data?.bots.some((b) => b.folders.length > 0) && (
          <p className="py-3 text-muted-foreground">{t("desk.emptyFolders")}</p>
        )}
        {data?.bots.flatMap((b) =>
          b.folders.map((f) => (
            <div key={b.botId + f.id}>
              {line(
                b.name + " / " + f.name,
                f.valid,
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onOpen({
                      id: crypto.randomUUID(),
                      botId: b.botId,
                      workspaceId: b.workspaceId,
                      projectId: f.id,
                      tab: "folders",
                    })
                  }
                >
                  {t("desk.fix")}
                </Button>,
                t("desk.folderMissing"),
              )}
            </div>
          )),
        )}
      </section>
    </div>
  );
}
