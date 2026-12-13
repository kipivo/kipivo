import { createStreamStore } from "../../src/stores/stream-store";
import { BotWorkbench } from "../../src/features/bot/bot-workbench";
import { SettingsDrawer } from "../../src/features/settings/settings-drawer";
import { CockpitFixture } from "./cockpit";
import { createRoot } from "react-dom/client";
import { VoidmixProvider } from "@kipivo/ui/web";
import { LocaleProvider } from "@kipivo/i18n/desktop";
import { BotPane } from "../../src/features/bot/bot-pane";
import { BotFloatChat } from "../../src/features/bot/bot-workbench-chat";
import "../../src/app.css";
const f = new URLSearchParams(location.search);
const profiles = ["Alpha", "Beta"].map((name, i) => ({
  name,
  modelId: "model-" + i,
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
const origin = {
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
    window.reply = (err, answeredBy = origin.answeredBy) =>
      err
        ? fail(new Error(err))
        : ok({ ...origin, ...input, answeredBy, threadId, id: "turn" + reqs.length });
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
    history: async () => [origin],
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
  botPlans: {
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
function SettingsFixture() {
  const client = {
    rpc: {
      providers: { list: async () => [{ ...profiles[0], secretKeyName: "fixture.key" }] },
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
  return (
    <SettingsDrawer
      userId="demo"
      open
      isTauri={false}
      connected
      hostId="fixture"
      apiBaseUrl=""
      client={client}
      onClose={noop}
      onStatusMessage={noop}
    />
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
      onBots={noop}
      onChat={noop}
    />
  );
}
createRoot(document.querySelector("#app")).render(
  <LocaleProvider locale="zh-CN">
    <VoidmixProvider locale="zh-CN">
      {f.has("workbench") ? (
        <WorkbenchFixture />
      ) : f.has("settings") ? (
        <SettingsFixture />
      ) : f.has("cockpit") ? (
        <CockpitFixture />
      ) : f.has("float") ? (
        <BotFloatChat {...props} />
      ) : (
        <BotPane {...props} />
      )}
    </VoidmixProvider>
  </LocaleProvider>,
);
