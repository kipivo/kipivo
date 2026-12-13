import { assistantUpdates, assistantInbox, type AssistantView } from "../../lib/assistant-inbox";
import type { CoreRpcClient } from "@kipivo/client";
import type { AssistantPolicy, Bot, Insight } from "@kipivo/protocol/domain";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { useEffect, useRef, useState } from "react";

type API = CoreRpcClient["assistant"];
type Report = Awaited<ReturnType<API["report"]>>;
interface AssistantPanelData {
  perform: (fn: () => Promise<Report | void>) => Promise<void>;
  api: API;
  scope: { workspaceId: string; botId: string };
  report: Report;
}
type Props = {
  rpc: CoreRpcClient;
  bot: Bot;
  open: (thread: string) => void;
  job: (id: string) => void;
  draft?: (value: string, thread: string, projectId?: string) => void;
  focus?: string;
  run: (id: string) => void;
};
export function useBotAssistantPane({ rpc, bot, open, job, draft, focus, run }: Props) {
  const t = useTranslations();
  const api: API = rpc.assistant;
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const { locale } = useLocale();
  const [permission, setPermission] = useState(
    () => typeof Notification !== "undefined" && Notification.permission === "granted",
  );
  const [report, setReport] = useState<Report>();
  const [tab, setTab] = useState<"review" | "goals" | "notes" | "operations" | "settings">(
    "review",
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [view, setView] = useState<AssistantView>("inbox"),
    [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const focusRef = useRef<HTMLElement>(null);
  const [requested, setRequested] = useState(focus);
  const { rows, byView, ids } = assistantInbox(report?.events ?? [], view, query, now, requested);
  useEffect(() => {
    if (!report || tab !== "review") return;
    const next = byView.later.map((e) => Date.parse(e.remindAt!)).sort((a, b) => a - b)[0];
    if (!next) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now() + 10));
    return () => clearTimeout(timer);
  }, [report, now, tab]);
  useEffect(() => {
    if (!requested || !report || tab !== "review") return;
    focusRef.current?.focus({ preventScroll: true });
    focusRef.current?.scrollIntoView({ block: "nearest" });
  }, [requested, !!report, tab]);
  const [criteria, setCriteria] = useState("");
  const [title, setTitle] = useState("");
  const [policy, setPolicy] = useState<AssistantPolicy>();
  const [days, setDays] = useState(90);
  const [topic, setTopic] = useState(""),
    [text, setText] = useState(""),
    [visibility, setVisibility] = useState<Insight["scope"]>("bot"),
    [folder, setFolder] = useState("");
  const generation = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    let live = true;
    alive.current = true;
    const token = ++generation.current;
    api.report({ workspaceId: bot.workspaceId, botId: bot.id }).then(
      (r) => {
        if (live && token === generation.current) setReport(r);
      },
      () => {
        if (live && token === generation.current) setError(true);
      },
    );
    return () => {
      live = false;
      alive.current = false;
    };
  }, [rpc, bot.id, bot.workspaceId]);
  useEffect(() => {
    if (tab !== "review" || busy || !report) return;
    let live = true;
    function update() {
      if (document.visibilityState === "hidden") return;
      const token = ++generation.current;
      void api.report({ workspaceId: bot.workspaceId, botId: bot.id }).then(
        (result) => {
          if (!live || token !== generation.current) return;
          setReport(result);
          setNow(Date.now());
        },
        () => {
          if (live && token === generation.current) setError(true);
        },
      );
    }
    assistantUpdates.addEventListener("changed", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      live = false;
      assistantUpdates.removeEventListener("changed", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [rpc, bot.id, bot.workspaceId, busy, tab, !!report]);
  async function perform(fn: () => Promise<Report | void>) {
    if (busy) return;
    setError(false);
    generation.current++;
    setRequested(undefined);
    setNow(Date.now());
    setBusy(true);
    try {
      const result = await fn();
      if (alive.current && result) {
        setReport(result);
        assistantUpdates.dispatchEvent(new Event("refresh"));
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const p = policy ?? report?.policy;
  const model = report?.profiles.find((m) => m.name === bot.modelProfile);
  const unread = byView.inbox.length;
  const normalized = (s: string) => s.normalize("NFKC").trim().toLowerCase();
  const conflict = (key: string, value: string, type: Insight["scope"], id?: string | null) =>
    report?.insights.find(
      (i) =>
        i.state === "accepted" &&
        i.scope === type &&
        i.projectId === (id ?? null) &&
        (normalized(i.key) === normalized(key) || normalized(i.text) === normalized(value)),
    );
  const projectId = visibility === "project" ? folder : undefined;
  const old = conflict(topic, text, visibility, projectId);
  const replace = (i?: Insight) => (i ? { replaceId: i.id, replaceVersion: i.version } : {});
  const panelData: AssistantPanelData | undefined =
    report && p ? { perform, api, scope, report } : undefined;
  return {
    busy,
    tab,
    setTab,
    t,
    unread,
    perform,
    api,
    scope,
    report,
    error,
    p,
    rpc,
    bot,
    job,
    run,
    review: panelData
      ? {
          panelData,
          requested,
          byView,
          setTab,
          view,
          setRequested,
          setView,
          setNow,
          query,
          setQuery,
          ids,
          rows,
          now,
          focusRef,
          run,
          open,
          draft,
        }
      : null,
    settings:
      panelData && p
        ? {
            panelData,
            p,
            setPolicy,
            setPermission,
            permission,
            policy,
            locale,
          }
        : null,
    goals: panelData
      ? {
          panelData,
          title,
          setTitle,
          criteria,
          setCriteria,
          rpc,
          bot,
          open,
          job,
          model,
          alive,
        }
      : null,
    notes: panelData
      ? {
          panelData,
          days,
          setDays,
          visibility,
          setVisibility,
          folder,
          setFolder,
          bot,
          topic,
          setTopic,
          text,
          setText,
          old,
          projectId,
          replace,
          conflict,
        }
      : null,
  };
}
export type BotAssistantPaneState = ReturnType<typeof useBotAssistantPane>;
