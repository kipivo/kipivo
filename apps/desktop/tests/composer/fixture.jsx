import { useStore } from "zustand";
import { createCockpitStore } from "../../src/stores/cockpit-store";
import { CockpitHeader } from "../../src/features/cockpit/cockpit-header";
import { DesktopOnboardingGate } from "../../src/features/onboarding/onboarding-gate";
import { useTranslations } from "@kipivo/i18n/desktop";
import { createStreamStore } from "../../src/stores/stream-store";
import { BotWorkbench } from "../../src/features/bot/bot-workbench";
import { SettingsDialog } from "../../src/features/settings/settings-dialog";
import { CockpitFixture } from "./cockpit";
import { createRoot } from "react-dom/client";
import { AppThemeRoot, VoidmixProvider } from "@kipivo/ui/web";
import { LocaleProvider } from "@kipivo/i18n/desktop";
import { ExtensionCenter, ToolActivity } from "../../src/features/bot/bot-extensions";
import { BotPane } from "../../src/features/bot/bot-pane";
import { BotFloatChat } from "../../src/features/bot/bot-workbench-chat";
import "../../src/app.css";
const f = new URLSearchParams(location.search);
const profiles = ["Alpha", "Beta"].map((name, i) => ({
  name,
  modelId: f.has("sameModelName") ? name : "model-" + i,
  modelRevision: (i ? "b" : "a").repeat(64),
  origin: "fixture",
  provider: "fixture",
  hasApiKey: true,
}));
const bot = {
  id: "bot1",
  workspaceId: "ws1",
  name: "Local Bot",
  modelProfile: "Alpha",
  environment: "local",
  folders: [{ id: "doc", name: "Docs", rootPath: "/fixture", workspaceId: "ws1", access: "write" }],
  skills: [],
};
const reqs = (window.reqs = []),
  empty = async () => [],
  noop = () => {};
const now = new Date().toISOString(),
  threadId = "thread";
const reminder = {
  id: "single",
  name: "汇率查询",
  modelProfile: "Beta",
  threadId,
  mode: "chat",
  delivery: f.has("query") ? undefined : "message",
  modelId: "test-model",
  maxRuns: 1,
  schedule: { kind: "interval", intervalSeconds: 120 },
  prompt: f.has("query") ? "查询当前时间" : "hello",
  status: "draft",
  version: 3,
  digest: "d".repeat(64),
  attempts: 0,
};
const origin = {
  workspaceId: bot.workspaceId,
  botId: bot.id,
  id: "turn0",
  threadId,
  question: "fixture Q",
  answer: "fixture A",
  references: [],
  answeredBy: "Alpha",
  createdAt: now,
  projectIds: [],
};
function request(input) {
  reqs.push(input);
  return new Promise((ok, fail) => {
    window.reply = (err, answeredBy = origin.answeredBy, answer = origin.answer) =>
      err
        ? fail(new Error(err))
        : ok({ ...origin, ...input, answeredBy, answer, threadId, id: "turn" + reqs.length });
  });
}
function preview(surface) {
  return (input) => {
    if (!f.has("stream")) return Promise.resolve("");
    window.progressRead = { surface, ...input };
    return new Promise((resolve) => {
      window.emitText = resolve;
    });
  };
}
const rpc = {
  skills: { list: empty },
  bots: {
    update: async () => ({
      ...bot,
      modelProfile: "Beta",
      folders: [...bot.folders, { ...bot.folders[0], id: "added", name: "New folder" }],
    }),
    list: async () => [bot],
    threads: async () => [{ threadId, title: "example", updatedAt: now }],
    history: async () =>
      window.reminderDelivered
        ? [
            origin,
            {
              ...origin,
              id: "delivered",
              initiatedBy: "automation",
              answer: "hello",
              question: "⏱ Single reminder",
            },
          ]
        : [origin],
    ask: request,
    stop: async () => {
      window.stopAttempts = (window.stopAttempts ?? 0) + 1;
      if (window.stopAttempts === 1) throw Error("interrupted");
      return window.stopAttempts > 2;
    },
    execute: async (input) => {
      window.reqs.push(input);
      return { runId: "run-accepted" };
    },
    progress: preview("main"),
  },
  botAutomations: {
    list: async () => {
      if (!f.has("reminder")) return [];
      if (window.reminderDelivered)
        return [
          {
            ...reminder,
            status: "exhausted",
            attempts: 1,
            latestRun: { status: "succeeded", reason: null },
          },
        ];
      if (f.has("paused")) return [{ ...reminder, status: "paused", reason: "target_changed" }];
      if (f.has("running"))
        return [
          {
            ...reminder,
            status: "exhausted",
            attempts: 1,
            latestRun: window.queryFailed
              ? { status: "failed", reason: "dispatch_failed" }
              : { status: "dispatching", reason: null },
          },
        ];
      return [reminder];
    },
    act: async (request) => {
      reqs.push(request);
      Object.assign(reminder, {
        status: "enabled",
        nextAt: new Date(Date.now() + 120000).toISOString(),
      });
      return reminder;
    },
  },
  botPlans: {
    inbox: empty,
    reports: async () => [
      {
        id: "plan",
        threadId,
        name: "QA",
        projectId: "doc",
        startedAt: now,
        readAt: now,
        findings: [{ kind: "run_failed", resolved: false, runId: "r1" }],
      },
    ],
  },
  botLibrary: { memories: async () => ({ suggestions: [] }) },
  botJobs: { updates: empty },
  botStudio: {
    followUps: empty,
    usage: async () => ({
      today: now.slice(0, 10),
      rows: [],
      profiles,
      staleProfiles: [],
      profileRevision: "d".repeat(64),
      policy: { revision: 0, rates: [], lightProfile: null, dailyTokens: null, dailyUsd: null },
    }),
  },
  assistant: {
    notices: empty,
    executors: empty,
    context: async () => ({
      profile: "Alpha",
      model: "model-0",
      origin: "fixture",
      digest: "c".repeat(64),
      projects: ["Docs"],
      attachments: [],
      history: 1,
      chars: 10,
      older: 0,
      skills: [],
      guides: [],
      memories: [],
      references: [],
      runs: [],
    }),
  },
  botWorkbench: {
    choices: async () => [
      {
        ...bot,
        botId: bot.id,
        models: profiles,
        progress: { active: 0, approvals: 0, failed: 0, unread: 0 },
      },
    ],
    chat: request,
    progress: preview("float"),
  },
};
const props = {
  profiles,
  rpc,
  userId: "demo",
  onActivate: noop,
  runs: [],
  stream: createStreamStore(),
  approvals: [],
  onRespond: noop,
  onSteer: noop,
  onCancelRun: noop,
  onVisibleRuns: noop,
  onRefresh: noop,
  onRun: noop,
  onSettings: noop,
};
const ui = createCockpitStore({ onboardingDone: true, botsOpen: true });
if (f.has("settings")) ui.setPanel("models");
const account = {
  user: { id: "demo", name: "Morgan", email: "morgan@example.test" },
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
  apiBaseUrl: "",
};
const health = { version: "1.0", hostId: "fixture", runnerConnected: true };
let settingsProfiles = profiles
  .slice(0, f.has("profiles") ? 2 : 1)
  .map((p) => ({ ...p, secretKeyName: "fixture.key" }));
const client = {
  rpc: {
    ...rpc,
    providers: {
      list: async () => settingsProfiles,
      test: async ({ profileName }) => ({
        profileName,
        modelId: "model-0",
        ok: false,
        catalog: "missing",
      }),
      remove: async ({ profileName, modelRevision }) => {
        const target = settingsProfiles.find((p) => p.name === profileName);
        if (!target || target.modelRevision !== modelRevision) return "stale";
        if (target.name === "Alpha") return "in-use";
        settingsProfiles = settingsProfiles.filter((p) => p !== target);
        return "removed";
      },
    },
    mcp: { list: async () => ({ servers: [], tools: [] }) },
    backup: {
      create: async () => ({ backupPath: "fixture.db", pagesCopied: 7 }),
      verify: async ({ backupDbPath }) => ({
        ok: backupDbPath === "fixture.db",
        compatibleWithCurrentSchema: true,
      }),
    },
  },
};
function ShellFixture() {
  const t = useTranslations();
  const panel = useStore(ui.store, (s) => s.panel);
  const onSignOut = async () => reqs.push("signOut");
  const gate = (
    <DesktopOnboardingGate
      account={f.has("login") ? null : account}
      isTauri={f.has("native")}
      connected
      health={health}
      client={client}
      workspaces={[]}
      onSignOut={onSignOut}
      onRefreshCore={noop}
      onCompleteOnboarding={() => ui.setPanel(null)}
      onDismiss={f.has("setup") ? undefined : () => ui.setPanel(null)}
    />
  );
  if (f.has("login") || f.has("setup")) return gate;
  return (
    <div style={{ width: "100%", height: "100dvh", display: "flex", flexDirection: "column" }}>
      <CockpitHeader
        t={t}
        ui={ui}
        connected
        showingBots
        setPanel={ui.setPanel}
        workspaces={[]}
        activity={{ brief: { attention: [], working: [] }, projects: [] }}
        client={client}
        account={account}
      />
      <BotPane {...props} />
      {panel === "setup" && gate}
      <SettingsDialog
        account={account}
        tab={panel === "setup" ? null : panel}
        isTauri={false}
        health={health}
        client={client}
        onNavigate={ui.setPanel}
        onSignOut={onSignOut}
        onStatusMessage={noop}
      />
    </div>
  );
}
function WorkbenchFixture() {
  const job = {
    kind: "jobs",
    state: "active",
    botId: bot.id,
    workspaceId: bot.workspaceId,
    projectId: "doc",
    at: now,
  };
  const data = {
    bots: [
      { ...bot, botId: bot.id },
      { ...bot, botId: "bot2", name: "Second Bot" },
    ],
    events: [
      { ...job, id: "j1", title: "Build index" },
      { ...job, id: "j2", title: "Validate docs" },
      { ...job, botId: "bot2", id: "j3", title: "Review changes" },
    ],
  };
  return (
    <BotWorkbench
      rpc={rpc}
      userId="fixture"
      activity={{ data, daily: { time: "", muted: [] }, watch: false, projects: [], reload: noop }}
      onOpen={(link) => reqs.push(link)}
      onRun={noop}
      onSettings={noop}
      onReconnect={noop}
      onChat={noop}
    />
  );
}
const piScope = { workspaceId: "test", botId: "chat" };
const web = {
  key: "web",
  kind: "web",
  version: "0.48.0",
  revision: "1".repeat(64),
  skills: [],
  tools: [{ name: "web_search", description: "Search the web" }],
};
const piRpc = {
  botMcp: {
    catalog: async () => [web],
    configure: async (grant) => {
      web.grant = grant;
      reqs.push(grant);
    },
    probe: async () => ["web_search"],
    activity: async () => [
      {
        ...piScope,
        id: "test",
        key: "web",
        tool: "web_search",
        status: window.approved ? "succeeded" : "pending",
        review: window.approved ? undefined : '{"query":"pi docs"}',
        digest: "a".repeat(64),
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 45000).toISOString(),
        sources: window.approved ? ["https://example.com/guide"] : [],
      },
    ],
    decide: async (input) => {
      window.approved = input.approve;
      reqs.push(input);
    },
  },
};
const locale = f.has("en") ? "en" : "zh-CN";
createRoot(document.querySelector("#app")).render(
  <AppThemeRoot>
    <LocaleProvider locale={locale}>
      <VoidmixProvider locale={locale}>
        {f.has("extensions") ? (
          <>
            <ExtensionCenter rpc={piRpc} scope={piScope} />
            <ToolActivity rpc={piRpc} scope={piScope} requestId="req" live />
          </>
        ) : f.has("workbench") ? (
          <WorkbenchFixture />
        ) : ["settings", "shell", "setup", "login"].some((key) => f.has(key)) ? (
          <ShellFixture />
        ) : f.has("cockpit") ? (
          <CockpitFixture />
        ) : f.has("float") ? (
          <BotFloatChat {...props} />
        ) : (
          <BotPane {...props} />
        )}
      </VoidmixProvider>
    </LocaleProvider>
  </AppThemeRoot>,
);
