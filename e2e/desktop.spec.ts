import { expect, test, type Page } from "@playwright/test";
import type {
  ArtifactQuery,
  AttemptRef,
  CatalogCommand,
  ComparisonQuery,
  ContextQuery,
  DraftSave,
  MemoryReview,
  PlanLookup,
  PlanSave,
  PlanSelection,
  ConversationLookup,
  RunReceiptQuery,
  ScheduleConfirm,
  ScheduleForm,
  ScheduleReceipt,
  ScheduleResolve,
  ScheduleSource,
  ScheduleReview,
  ResumeTaskInput,
  Server,
  TaskHistoryQuery,
  TraceQuery,
} from "../apps/desktop/src/mygo.gen";

// Exercise the generated TypeScript bindings at the WebView boundary. Go tests
// separately exercise the real bridges with disposable SQLite and HTTP fixtures.
async function installBridge(page: Page) {
  await page.addInitScript(() => {
    const threads: Array<{
      id: string;
      title: string;
      botId: string;
      pinnedAt?: string;
      selectionRevision: number;
      lastActivityAt: string;
    }> = ["Alpha", "Beta"].map((id) => ({
      id,
      title: id,
      botId: "bot",
      selectionRevision: 0,
      lastActivityAt: new Date().toISOString(),
    }));
    const plugin = {
      name: "text-stats",
      version: "12345678",
      tools: [{ name: "text_stats", description: "统计文本", schema: '{"type":"object"}' }],
    };
    let pluginSource = "";
    let pluginEnabled = false;
    let servers: Server[] = [];
    const plugins = () => (pluginSource ? [{ ...plugin, enabled: pluginEnabled }] : []);
    const translate = {
      name: "translate",
      version: "abc",
      template: true,
      manualOnly: true,
      builtin: true,
      enabled: true,
      hint: "[目标语言] [文本]",
      description: "翻译",
    };
    let automatic = false,
      installed = false,
      enabled = false,
      unread = true,
      ran = false;
    const demo = {
      name: "weekly-review",
      description: "周报示例",
      version: "12345678",
      triggers: ["周报"],
    };
    const skills = () => (installed ? [translate, { ...demo, enabled, automatic }] : [translate]);
    let cancelled = false;
    let notifications = false;
    let chatProposal: string | undefined;
    const conversionRequest = "两分钟后告诉我200日元是多少人民币";
    let review:
      | { id: string; form: ScheduleForm; origin?: string; draft?: string; proposalId?: string }
      | undefined;
    let scheduleReceipt: ScheduleReceipt | undefined;
    let fired = false;
    const dueMs = Date.now() + 120000;
    function prepareSchedule(input: ScheduleReview) {
      if (!input.form) throw Error("missing form");
      if (
        input.form.requireSearch &&
        input.form.modelId !== "search-model" &&
        !localStorage.getItem("tools")
      )
        return {
          operation: input.operation,
          route: "clarify",
          issue: "tools_required",
          form: input.form,
          slots: 0,
        };
      const id = crypto.randomUUID();
      review = {
        id,
        form: input.form,
        origin: input.source?.conversationId,
        draft: input.source?.draft,
        proposalId: input.source?.proposalId,
      };
      return {
        operation: input.operation,
        route: "review",
        form: input.form,
        botName: "Test",
        providerName: "Demo",
        originConversationId: review.origin,
        slots: 0,
        reviewId: id,
        previewMs: [dueMs],
        expiresMs: localStorage.getItem("expire-review") ? Date.now() - 1 : dueMs,
      };
    }
    const scheduleItem = () => ({
      id: "sample-schedule",
      revision: 1,
      state: fired ? "consumed" : "active",
      enabled: !fired,
      action: review?.form.action,
      rule: { kind: "once" },
      name: review?.form.name,
      timezone: review?.form.timezone,
      cronExpr: "",
      nextRunAt: new Date(dueMs).toISOString(),
    });
    const resultItem = () => ({
      id: "sample-occurrence",
      botId: localStorage.getItem("inbox-peer") ? "peer" : "bot",
      name: review?.form.name,
      scheduleId: "sample-schedule",
      status: localStorage.getItem("blocked-search") ? "failed" : "completed",
      tokenLimit: review?.form.tokenLimit,
      unread,
      action: review?.form.action,
      result: localStorage.getItem("blocked-search") ? "" : "[提示](https://example.invalid) /help",
      time: new Date(dueMs + 1000).toISOString(),
      timezone: review?.form.timezone,
      finishedAt: new Date(dueMs + 1000).toISOString(),
      dueMs,
      conversationId: review?.origin,
      messageId: "",
      coalesced: 0,
      reason: localStorage.getItem("blocked-search") ? "search_blocked" : "",
      errorCode: localStorage.getItem("blocked-search") ? "SEARCH_BLOCKED" : undefined,
      ...(localStorage.getItem("budget-exceeded") && {
        status: "failed",
        reason: "run_failed",
        errorCode: "TOKEN_BUDGET_EXCEEDED",
        result: "",
        inputTokens: 4087,
        outputTokens: 277,
      }),
    });
    function scheduleWake() {
      window.dispatchEvent(new CustomEvent("schedule:changed", { detail: "sample-occurrence" }));
    }
    window.addEventListener("fire-schedule", () => {
      fired = true;
      scheduleWake();
    });
    let botLoaded = false;
    let searchSettings = {
      primary: "duckduckgo",
      fallback: "auto",
      searxUrl: "",
      hasBraveKey: false,
      hasTavilyKey: false,
      customDuckDuckGo: false,
    };
    const bot = {
      id: "bot",
      name: "Test",
      isDefault: true,
      instructions: "",
      webSearch: true,
      fetchContent: true,
      scheduledWebSearch: false,
      scheduledFetchContent: false,
    };
    const attachments: { id: string; name: string }[] = [];
    const taskSteps = [
      {
        text: "校验",
        needs: [],
        providerId: "demo",
        modelId: "test",
        checkpoint: { position: 1, state: "succeeded", artifactId: "a", stepId: "first" },
      },
      {
        text: "核对",
        needs: [1],
        providerId: "demo",
        modelId: "test",
        uncertainCallId: "u",
        checkpoint: { position: 2, state: "uncertain", stepId: "second" },
      },
    ];
    const pinnedPlan = (n: number) => ({
      anchor: "one",
      revision: n,
      goal: "本地校验",
      steps: [
        { id: "first", text: "校验", done: false },
        { id: "second", text: n === 1 ? "核对原文" : "核对新版", done: false, dependsOn: [1] },
      ],
    });
    const inspection = (n: number) => ({
      runId: n === 1 ? "initial" : "revised",
      attemptNo: n,
      status: n === 1 ? "interrupted" : "completed",
      kind: n === 1 ? "start" : "replay",
      planRevision: n,
      planAnchor: "one",
      previous: n === 1 ? "" : "initial",
      next: n === 1 ? "revised" : "",
      lastSeq: 3,
      reportId: n === 1 ? "" : "a",
      elapsedMs: 513,
      usage: {
        calls: n === 1 ? 2 : 1,
        reportedInput: 16,
        reportedOutput: 7,
        retained: n === 1 ? 1088 : 0,
        unmeasured: n === 1 ? 1 : 0,
        charged: n === 1 ? 1111 : 23,
      },
      steps: taskSteps.map((s, i) => ({
        providerId: s.providerId,
        modelId: s.modelId,
        needs: s.needs,
        wave: i + 1,
        dependencies: i ? ["first"] : [],
        startedAt: "2026-12-16T10:00:00Z",
        durationMs: 213,
        checkpoint: {
          ...s.checkpoint,
          branchId: "branch-" + i,
          modelCallId: n === 2 && i === 0 ? "" : "call-" + i,
          charged: n === 2 && i === 0 ? 0 : 23,
          state: n === 1 ? s.checkpoint.state : i ? "succeeded" : "reused",
          producerRunId: i ? "revised" : "initial",
          artifactId: i === 0 || n === 2 ? "a" : "",
        },
      })),
    });
    let active = false;
    let accepted = "";
    let approved = false;
    let paired = false;
    const delivery = () => localStorage.getItem("delivery");
    const team = () => !!localStorage.getItem("team") || !!delivery();
    const members = () => [
      { ...bot, partnerIds: paired ? ["peer"] : [] },
      {
        ...bot,
        id: "peer",
        name: "资料员",
        isDefault: false,
        specialty: "核实来源",
        partnerIds: paired ? ["bot"] : [],
      },
    ];
    const events = () =>
      team()
        ? [
            {
              runId: "live",
              seq: approved ? 2 : 1,
              kind: approved ? "tool.finished" : "approval.required",
              payload: JSON.stringify({
                toolName: "delegate_bot_" + (delivery() || "test"),
                callId: "delegate",
                displaySummary:
                  delivery() === "reference" ? "当前对话 · 引用 #conv_source" : "资料员",
                destination: "demo:research",
                status: "completed",
              }),
            },
          ]
        : ["web_search", "fetch_content"].map((toolName, i) => ({
            runId: "live",
            seq: i + 1,
            kind: !approved && i === 1 ? "approval.required" : "tool.finished",
            payload: btoa(
              JSON.stringify({
                toolName,
                callId: "c" + i,
                capability: toolName,
                displaySummary: toolName,
                status: "completed",
                sources: i === 0 ? [{ id: "s", url: "https://example.com/", title: "Source" }] : [],
              }),
            ),
          }));
    const calls: string[] = [];
    const workspaceCalls: string[] = [];
    Object.assign(window, { testCalls: calls, workspaceCalls });
    let pending = false;
    let saved = false;
    const account = { name: "Test", id: "one", email: "one@example.invalid" };
    const runtime = {
      on(name: string, listener: (value: unknown) => void) {
        const receive = (event: Event) => listener((event as CustomEvent).detail);
        window.addEventListener(name, receive);
        return () => window.removeEventListener(name, receive);
      },
      async callWith(method: string, args: unknown[], options?: { signal?: AbortSignal }) {
        const operation = /^(Chat|Tasks|Schedules)\.(Query|Invoke)$/.test(method)
          ? method + "." + Object.keys(args[0] as object)[0]
          : method;
        if (localStorage.getItem("hold-read") === operation) {
          localStorage.removeItem("hold-read");
          calls.push("started:" + operation);
          return new Promise<never>((_, reject) => {
            options?.signal?.addEventListener(
              "abort",
              () => {
                calls.push("aborted:" + operation);
                reject(new DOMException("Cancelled", "AbortError"));
              },
              { once: true },
            );
          });
        }
        if (/^(Chat|Tasks|Schedules)\.(Query|Invoke)$/.test(method)) {
          const entries = Object.entries(args[0] as Record<string, unknown>);
          if (args.length !== 1 || entries.length !== 1 || !entries[0])
            throw Error("expected one operation");
          const [key, payload] = entries[0];
          if (key === "conversation.intent" && (payload as { task: string }).task === "等一下") {
            options?.signal?.addEventListener("abort", () => calls.push("old-intent-aborted"), {
              once: true,
            });
          }
          const value = await fixture.reply(operation, [payload]);
          if (
            method === "Schedules.Invoke" &&
            ["create", "replace", "resume", "occurrence.retry"].includes(key)
          )
            return { changed: true, receipt: value };
          return { [key]: value };
        }
        return fixture.reply(method, args);
      },
    };
    const fixture = {
      async reply(method: string, args: unknown[]) {
        if (!/^(Desktop|Account)\./.test(method)) workspaceCalls.push(method);
        const first = args[0];
        if (method === "Desktop.OpenAtLogin") return localStorage.getItem("fixture-login") === "on";
        if (method === "Desktop.SetOpenAtLogin") {
          localStorage.setItem("fixture-login", first ? "on" : "off");
          return Boolean(first);
        }
        switch (method) {
          case "Account.AuthCapabilities":
            return {
              emailCodes: localStorage.getItem("mail") === "1",
              providers: localStorage.getItem("social") ? ["google", "github"] : [],
            };
          case "Account.SocialLogin": {
            if (localStorage.getItem("hold-oauth")) {
              await new Promise<void>((_, reject) =>
                Object.assign(window, {
                  cancelSocial: () => reject(Error("account.oauth_cancelled")),
                }),
              );
            }
            if (args[1] === account.id) {
              localStorage.setItem("linked", String(first));
              return {};
            }
            if (args[1] !== "") throw Error("wrong owner");
            localStorage.removeItem("signed-out");
            return { ...account, workspaceId: "one" };
          }
          case "Account.CancelSocialLogin":
            Reflect.get(window, "cancelSocial")?.();
            return;
          case "Account.UnlinkLoginMethod":
            if (first !== account.id || args[1] !== "link-id") throw Error("wrong link");
            localStorage.removeItem("linked");
            return;
          case "Account.LoginMethods": {
            if (first !== account.id) throw Error("wrong owner");
            const provider = localStorage.getItem("linked");
            return { password: true, accounts: provider ? [{ id: "link-id", provider }] : [] };
          }
          case "Account.EmailCode": {
            const action = first as { action: string; code?: string };
            if (action.action === "reset" || action.action === "verify") {
              if (action.code !== "123456") throw Error("invalid email code");
            }
            calls.push(action.action);
            return;
          }
          case "Account.Startup":
            return {
              baseUrl: "http://127.0.0.1:3001",
              cleanupPending: localStorage.getItem("blocked") === "1",
            };
          case "Account.RetryCredentialCleanup":
            localStorage.removeItem("blocked");
            return;
          case "Account.LoginSessions":
            return args[2]
              ? []
              : [
                  {
                    id: "remote",
                    current: false,
                    createdAt: "2026-01-01",
                    expiresAt: "2026-02-01",
                  },
                ];
          case "Automations.Invoke": {
            const command = args[1] as CatalogCommand;
            if (first !== "bot" || Object.keys(command).length !== 1) throw Error("wrong scope");
            if (command["plugins.install"]) {
              const input = command["plugins.install"];
              if (
                input.name !== plugin.name ||
                input.reviewed !== plugin.version ||
                input.previous !== ""
              )
                throw Error("plugin.conflict");
              pluginSource = input.source;
              pluginEnabled = false;
              return { plugins: plugins() };
            }
            if (command["plugins.bind"]) {
              const input = command["plugins.bind"];
              if (
                input.name !== plugin.name ||
                input.version !== plugin.version ||
                input.enabled == null
              )
                throw Error("plugin.conflict");
              pluginEnabled = input.enabled;
              return { plugins: plugins() };
            }
            if (command["plugins.remove"]) {
              const input = command["plugins.remove"];
              if (input.name !== plugin.name || input.version !== plugin.version)
                throw Error("plugin.conflict");
              pluginSource = "";
              return { plugins: plugins() };
            }
            if (command["skills.install"]) {
              const input = command["skills.install"];
              if (
                !input.package.files.length ||
                input.reviewed !== demo.version ||
                input.previous !== ""
              )
                throw Error("skill.conflict");
              installed = true;
              return { skills: skills() };
            }
            if (command["skills.bind"]) {
              const input = command["skills.bind"];
              if (input.name !== demo.name || input.version !== demo.version)
                throw Error("wrong binding");
              enabled = input.mode !== "disabled";
              automatic = input.mode === "automatic";
              return { skills: skills() };
            }
            if (command["skills.remove"]) {
              const input = command["skills.remove"];
              if (input.name !== demo.name || input.version !== demo.version)
                throw Error("skill.conflict");
              installed = enabled = automatic = false;
              return { skills: skills() };
            }
            if (command["servers.discover"]) {
              servers = [
                { ...command["servers.discover"], id: "local", methods: ["echo"], enabled: false },
              ];
              return { servers };
            }
            if (command["servers.enable"]) {
              const input = command["servers.enable"];
              if (!servers[0] || servers[0].id !== input.id || input.enabled == null)
                throw Error("unknown server");
              servers[0].enabled = input.enabled;
              return localStorage.getItem("fail-catalog-refresh")
                ? { refreshFailed: true }
                : { servers };
            }
            if (command["servers.remove"]?.id === "local") {
              servers = [];
              return { servers };
            }
            throw Error("unknown catalog command");
          }
          case "Automations.ListPlugins":
            return plugins();
          case "Automations.InspectPlugin":
            if (first !== plugin.name || !String(args[1]).includes("pi.registerTool"))
              throw Error("plugin.runtime_failed");
            return plugin;
          case "Automations.PluginSource":
            return pluginSource;
          case "Automations.ListSkills":
            return skills();
          case "Automations.DiscoverPiResources":
            return [
              { id: "fixture", origin: "~/.pi/agent/skills/weekly-review/SKILL.md", info: demo },
            ];
          case "Automations.MatchSkill":
            if (String(args[1]).startsWith("/translate "))
              return { name: "translate", template: true };
            return {
              name:
                enabled && String(args[1]).startsWith("/skill:weekly-review")
                  ? "weekly-review"
                  : "",
            };
          case "Automations.InspectSkill": {
            const src = first as {
              package?: unknown;
              resourceId?: string;
              installed?: { name: string; version: string };
            };
            if (src.package) return { info: demo };
            if (
              src.resourceId !== "fixture" &&
              !(
                installed &&
                src.installed?.name === demo.name &&
                src.installed.version === demo.version
              )
            )
              throw Error("invalid resource");
            return {
              info: demo,
              package: { files: [{ path: "SKILL.md", content: "Review this local fixture" }] },
            };
          }
          case "Automations.InboxPage":
            if (fired) return { items: [resultItem()], unread: unread ? 1 : 0, hasMore: false };
            return {
              items: !ran
                ? []
                : [
                    {
                      id: "finished",
                      name: "Test result",
                      status: "completed",
                      unread,
                      time: new Date().toISOString(),
                      conversationId: "Alpha",
                    },
                  ],
              unread: ran && unread ? 1 : 0,
              hasMore: false,
            };
          case "Automations.MarkRead":
            unread = false;
            if (fired) scheduleWake();
            return;
          case "Schedules.Invoke.cron.run":
            ran = true;
            return;
          case "Automations.ListServers":
            if (localStorage.getItem("fail-catalog-refresh") === "twice")
              throw Error("unavailable");
            return servers;
          case "Schedules.Query.conversation":
            if (scheduleReceipt && first === review?.origin)
              return {
                upcoming: fired ? [] : [scheduleItem()],
                results: fired ? [resultItem()] : [],
                total: 1,
              };
            return { upcoming: [], results: [], total: 0 };
          case "Schedules.Query.proposal": {
            const source = first as ScheduleSource;
            if (
              !chatProposal ||
              source.proposalId !== chatProposal ||
              source.conversationId !== "Alpha" ||
              source.draft !== "" ||
              source.selectionRevision !== 2
            )
              throw Error("unexpected proposal source");
            return prepareSchedule({
              operation: "create",
              botId: "bot",
              source,
              form: {
                kind: "once",
                timezone: "Asia/Shanghai",
                at: "2030-02-01T12:34:56",
                missedPolicy: "skip",
                action: "agent.prompt",
                name: "定时查询",
                text: "告诉我200日元是多少人民币",
                providerId: "demo",
                modelId: "custom",
                requireSearch: true,
              },
            });
          }
          case "Schedules.Invoke.dismiss":
            if ((first as ScheduleSource).proposalId !== chatProposal) throw Error("wrong draft");
            chatProposal = undefined;
            return;
          case "Schedules.Invoke.translate":
          case "Schedules.Query.resolve": {
            const input = first as ScheduleResolve;
            const paid = method === "Schedules.Invoke.translate";
            if (paid) Reflect.set(window, "lastRoutingModel", input.router ?? null);
            if (paid && localStorage.getItem("stale-schedule-source"))
              throw Error("STALE_SELECTION: schedule.changed");
            if (paid && localStorage.getItem("schedule-unclear"))
              return {
                operation: "create",
                route: "clarify",
                issue: "translation_unclear",
                slots: 0,
              };
            if (!paid && input.source.draft === "一个半小时后提醒我喝水")
              return { operation: "create", route: "clarify", issue: "ambiguous_time", slots: 0 };
            if (
              paid &&
              (input.providerId !== "demo" ||
                input.modelId !== "custom" ||
                Object.keys(input.source).sort().join(",") !==
                  "conversationId,draft,selectionRevision")
            )
              throw Error("unexpected model input");
            if (input.source.draft === "北京天气如何")
              return { operation: "create", route: "chat", needsWeb: true, slots: 0 };
            if (paid && input.source.draft === "两分钟后告诉我200日元是多少人民币")
              return prepareSchedule({
                operation: "create",
                botId: input.botId,
                source: input.source,
                form: {
                  kind: "once",
                  timezone: input.timezone,
                  at: "2030-02-01T12:34:56",
                  missedPolicy: "skip",
                  action: "agent.prompt",
                  name: "定时查询",
                  text: "告诉我200日元是多少人民币",
                  providerId: input.providerId,
                  modelId: input.modelId,
                  requireSearch: true,
                },
              });
            if (
              !(paid && input.source.draft.includes("喝水")) &&
              input.source.draft !== "2分钟后发我下当前的时间" &&
              !localStorage.getItem("force-review")
            )
              return { operation: "create", route: "chat", slots: 0 };
            return prepareSchedule({
              operation: "create",
              botId: input.botId,
              source: input.source,
              form: {
                kind: "once",
                timezone: input.timezone,
                at: "2030-02-01T12:34:56",
                missedPolicy: "run_once",
                action: paid ? "local.reminder" : "local.clock",
                name: paid ? "提醒" : "本机报时",
                text: paid ? "喝水" : "",
              },
            });
          }
          case "Schedules.Query.review":
            return prepareSchedule(first as ScheduleReview);
          case "Schedules.Invoke.create": {
            const input = first as ScheduleConfirm;
            if (!review || input.reviewId !== review.id || !input.requestId || scheduleReceipt)
              throw Error("schedule.changed");
            if (review.proposalId) {
              if (review.proposalId !== chatProposal) throw Error("schedule.changed");
              chatProposal = undefined;
            } else if (review.origin) {
              if ((localStorage.getItem("draft:" + review.origin) ?? "") !== review.draft)
                throw Error("schedule.changed");
              localStorage.removeItem("draft:" + review.origin);
            }
            scheduleReceipt = {
              ...input,
              operation: "create",
              revision: 1,
              scheduleId: "sample-schedule",
              dueMs,
            };
            scheduleWake();
            if (localStorage.getItem("drop-schedule")) throw Error("lost confirmation");
            return scheduleReceipt;
          }
          case "Schedules.Query.receipt":
            return first === scheduleReceipt?.requestId ? scheduleReceipt : undefined;
          case "Schedules.TakeFocus":
            return "";
          case "Chat.Invoke.cleanup.retry":
            localStorage.removeItem("pending");
            return 0;
          case "Chat.Invoke.draft.save": {
            const draft = first as DraftSave;
            localStorage.setItem("draft:" + draft.conversationId, String(draft.content));
            return true;
          }
          case "Chat.Query.model.limits":
            return { global: 8, provider: 4, model: 4 };
          case "Chat.Invoke.model.configure":
            localStorage.setItem("parallel-limit", JSON.stringify(first));
            return true;
          case "Tasks.Query.workspace": {
            const query = first as { botId: string; state: string; conversationId: string };
            const activeTask = localStorage.getItem("center-live");
            const state = activeTask ? "active" : "finished";
            const row = {
              conversationId: "Alpha",
              botId: "bot",
              botName: "Test",
              title: "Alpha",
              state,
              selectionRevision: 17,
              reportMessageId: activeTask ? "" : "one",
              spent: 1134,
              tokenLimit: 20000,
              kind: "replay",
              createdAt: "2026-12-16T10:00:00Z",
              task: {
                taskId: "plan-one",
                inputMessageId: "one",
                runId: activeTask || "revised",
                attemptNo: 2,
                status: activeTask ? "running" : "completed",
                goal: "本地校验",
                saved: activeTask ? 1 : 2,
                total: 2,
                uncertain: 0,
                reportId: activeTask ? "" : "a",
                planRevision: 2,
              },
            };
            const match =
              (!query.state || query.state === state) &&
              (!query.botId || query.botId === "bot") &&
              (!query.conversationId || query.conversationId === "Alpha");
            return { items: match ? [row] : [], next: "" };
          }
          case "Tasks.Invoke.cancel": {
            const ref = first as AttemptRef;
            if (
              ref.conversationId !== "Alpha" ||
              ref.taskId !== "plan-one" ||
              ref.runId !== localStorage.getItem("center-live")
            )
              throw Error("stale");
            localStorage.setItem("center-stop", ref.runId);
            localStorage.removeItem("center-live");
            return true;
          }
          case "Tasks.Query.inspect": {
            const ref = first as AttemptRef;
            if (ref.runId === "revised" && localStorage.getItem("delay-inspection")) {
              localStorage.removeItem("delay-inspection");
              await new Promise<void>((resolve) => {
                window.addEventListener("release-inspection", () => resolve(), { once: true });
                localStorage.setItem("awaiting-inspection", "yes");
              });
              localStorage.removeItem("awaiting-inspection");
            }
            const view = inspection(ref.runId === "initial" ? 1 : 2);
            const gap = !!localStorage.getItem("trace-gap");
            const long = !!localStorage.getItem("long-trace");
            if (long) view.lastSeq = 66;
            const events = Array.from({ length: long ? 64 : 3 }, (_, i) => i + 1)
              .filter((i) => i !== 2 || !gap)
              .map((seq) => ({
                seq,
                kind: ["", "run.started", "tool.finished", "run.completed"][seq] ?? "run.started",
                step: seq === 2 ? 2 : 0,
                branchId: "branch-1",
                createdAt: "2026-12-16T10:00:00Z",
              }));
            return { view, trace: { gap, through: view.lastSeq, lastSeq: view.lastSeq, events } };
          }
          case "Tasks.Query.trace": {
            const cursor = first as TraceQuery;
            if (
              cursor.after !== 64 ||
              cursor.through !== 66 ||
              cursor.runId !== "revised" ||
              cursor.taskId !== "plan-one" ||
              cursor.conversationId !== "Alpha"
            )
              throw Error("unpinned event page");
            return {
              gap: false,
              through: 66,
              lastSeq: 70,
              events: [65, 66].map((seq) => ({
                seq,
                kind: "run.completed",
                createdAt: "2026-12-16T10:00:00Z",
              })),
            };
          }
          case "Tasks.Query.compare":
            return {
              before: inspection((first as ComparisonQuery).before),
              after: inspection((first as ComparisonQuery).after),
              spent: 1134,
              tokenLimit: 20000,
              differences: [
                { stepId: "first", changes: ["reused"] },
                { stepId: "second", changes: ["edited", "called"] },
              ],
            };
          case "Tasks.PreviewRestore":
            return {
              current: pinnedPlan(2),
              historical: pinnedPlan(1),
              previewHash: "restore-hash",
            };
          case "Tasks.RestorePlan":
            if (args[1] !== "restore-hash") throw Error("stale preview");
            localStorage.setItem("restored-source", JSON.stringify(first));
            return { ...pinnedPlan(1), revision: 3 };
          case "Tasks.Query.history": {
            const query = first as TaskHistoryQuery;
            if (query.runId && localStorage.getItem("moved-attempt")) {
              localStorage.setItem("stale-attempt", JSON.stringify([query.taskId, query.runId]));
              throw Error("STALE_SELECTION: task.preview_changed");
            }
            if (query.conversationId !== "Alpha")
              return { page: { items: [], next: "" }, selectedId: "" };
            const row = {
              taskId: "plan-one",
              goal: "本地校验",
              inputMessageId: "one",
              runId: "initial",
              planRevision: 1,
              saved: 1,
              total: 2,
              uncertain: 1,
            };
            const detail = {
              runId: "initial",
              attemptNo: 1,
              kind: "start",
              planAnchor: "",
              planRevision: 1,
              planGoal: "整理交付",
              steps: taskSteps,
              status: "interrupted",
              tokenLimit: 20000,
              spent: 6000,
            };
            const selection = localStorage.getItem("moved-attempt")
              ? { ...detail, previous: "previous", attemptNo: 2, kind: "resume" }
              : detail;
            return { page: { items: [row], next: "" }, selectedId: row.taskId, detail: selection };
          }
          case "Tasks.Query.artifact": {
            const query = first as ArtifactQuery;
            if (query.artifactId !== "a") throw Error("wrong artifact");
            return query.offset === 0 ? { text: "校", next: 3 } : { text: "验完成", next: 0 };
          }
          case "Tasks.PreviewAttempt": {
            if (first !== "resume" && first !== "replay") throw Error("unknown attempt mode");
            const replay = first === "replay";
            return {
              previewHash: replay ? "replay-preview" : "preview",
              newCalls: 1,
              steps: replay
                ? taskSteps.map((step) => ({ ...step, uncertainCallId: "" }))
                : taskSteps,
              unknownCalls: replay ? [] : ["u"],
              cancelledSteps: replay ? [] : ["second"],
              stopped: !replay,
              spent: 6000,
              tokenLimit: 20000,
            };
          }
          case "Tasks.SubmitAttempt": {
            const input = args[1] as ResumeTaskInput;
            if (first === "replay" && input.previewHash === "replay-preview") {
              localStorage.setItem("task-replay-submission", JSON.stringify(input));
              return { taskId: "plan-one", runId: "replayed", attemptNo: 2 };
            }
            if (first !== "resume" || input.previewHash !== "preview")
              throw Error("REQUEST_CONFLICT: task.preview_changed");
            if (localStorage.getItem("conflicting-receipt")) {
              accepted = input.clientRequestId;
              throw Error("REQUEST_CONFLICT: chat.request_conflict");
            }
            const delay = localStorage.getItem("delayed-resume");
            if (delay) {
              accepted = input.clientRequestId;
              await new Promise<void>((resolve) => {
                window.addEventListener("release-resume", () => resolve(), { once: true });
              });
              localStorage.setItem("answer", "续跑已完成");
              if (delay === "lost") throw Error("lost acknowledgement");
              return { taskId: "plan-one", runId: "resumed", attemptNo: 2 };
            }
            const prev = localStorage.getItem("task-submission");
            if (!prev) {
              localStorage.setItem("task-submission", JSON.stringify(input));
              throw Error("lost acknowledgement");
            }
            if (prev !== JSON.stringify(input)) throw Error("changed id");
            localStorage.setItem("task-acknowledged", "yes");
            return { taskId: "plan-one", runId: "resumed", attemptNo: 2 };
          }
          case "Tasks.Query.state":
            return {
              plan: JSON.parse(
                localStorage.getItem("task-plan:" + (first as PlanSelection).conversationId) ??
                  '{"anchor":"","revision":0,"goal":"","steps":[]}',
              ),
              candidates:
                localStorage.getItem("memory-proposal") &&
                (first as PlanSelection).conversationId === "Alpha"
                  ? [
                      {
                        messageId: "question",
                        content: "文档默认使用中文",
                        proposalId: "note",
                        expiresAtMs: Number(localStorage.getItem("memory-proposal")),
                      },
                    ]
                  : localStorage.getItem("memory-suggestion")
                    ? [{ messageId: "one", content: "文档默认使用中文" }]
                    : [],
              nextSteps:
                localStorage.getItem("next-steps") &&
                (first as PlanSelection).conversationId === "Alpha"
                  ? {
                      proposalId: "next",
                      expiresAtMs: Number(localStorage.getItem("next-steps")),
                      messageId: "answer",
                      steps: ["北京天气如何", "整理引用"],
                    }
                  : undefined,
            };
          case "Tasks.Invoke.plan.save": {
            const previous = JSON.parse(
              localStorage.getItem("task-plan:" + (first as PlanSave).conversationId) ??
                '{"revision":0}',
            );
            localStorage.setItem("previous-plan", JSON.stringify(previous));
            const plan = {
              ...(first as PlanSave).plan,
              revision: previous.revision + 1,
              parentRevision: previous.revision,
            };
            localStorage.setItem(
              "task-plan:" + (first as PlanSave).conversationId,
              JSON.stringify(plan),
            );
            return plan;
          }
          case "Tasks.Query.plans":
            return (first as PlanLookup).versions.map(({ anchor, revision }) =>
              anchor === "one"
                ? pinnedPlan(revision)
                : JSON.parse(localStorage.getItem("previous-plan") ?? "null"),
            );
          case "Tasks.Invoke.plan.suggest":
            return {
              plan: {
                anchor: "",
                revision: 0,
                goal: "核对清单",
                steps: [{ text: "整理资料", done: false }],
              },
              candidates: [],
            };
          case "Tasks.Invoke.memory.review": {
            const review = first as MemoryReview;
            if (localStorage.getItem("memory-proposal")) {
              if (
                review.conversationId !== "Alpha" ||
                review.candidate.proposalId !== "note" ||
                review.candidate.messageId !== "question"
              )
                throw Error("wrong proposal");
              localStorage.removeItem("memory-proposal");
            }
            localStorage.removeItem("memory-suggestion");
            localStorage.setItem("memory-choice", String(review.accept));
            localStorage.setItem("memory-replaced", review.candidate.replacesId ?? "");
            return true;
          }
          case "Tasks.Invoke.proposal.dismiss": {
            const input = first as {
              conversationId: string;
              proposalId: string;
              slot: string;
            };
            if (
              input.conversationId !== "Alpha" ||
              input.proposalId !== "next" ||
              input.slot !== "nextSteps"
            )
              throw Error("wrong next steps proposal");
            localStorage.removeItem("next-steps");
            localStorage.setItem("next-steps-dismissed", input.proposalId);
            return true;
          }
          case "Chat.Query.model.calls":
            return {
              items: [
                {
                  id: (first as { before?: string }).before ? "older-call" : "local-call",
                  modelId: (first as { before?: string }).before ? "earlier-model" : "test-model",
                  kind: "chat",
                  status: "completed",
                  createdAt: new Date().toISOString(),
                  durationMs: 18,
                  inputTokens: 48,
                  outputTokens: 6,
                },
              ],
              next: (first as { before?: string }).before ? "" : "local-call",
            };
          case "Chat.Query.model.call":
            localStorage.setItem("expanded-call", (first as { callId: string }).callId);
            return {
              id: "local-call",
              modelId: "test-model",
              providerId: "demo",
              kind: "chat",
              status: "completed",
              createdAt: new Date().toISOString(),
              providerMessageId: "reply-42",
              durationMs: 18,
              inputTokens: 48,
              outputTokens: 6,
              snapshot: {
                messageIds: ["one"],
                omitted: 0,
                summaryCount: 4,
                planRevision: 2,
                estimatedInput: 50,
                maxOutput: 0,
                window: 4096,
                toolResults: 0,
              },
            };
          case "Chat.Query.context.preview":
            return {
              instructions: "Synthetic context",
              expandedPrompt: (first as ContextQuery).draft.startsWith("/translate ")
                ? "Translate to English · Hello"
                : undefined,
              summarized: (first as ContextQuery).modelId === "other" ? 18 : 0,
              summaryPending: (first as ContextQuery).modelId === "other",
              estimatedTokens: 25,
              window: 4096,
              retained: 1,
              omitted: 0,
            };
          case "Providers.ListModels":
            if (localStorage.getItem("key-locked"))
              throw Error("STORAGE_UNAVAILABLE: provider.keychain_locked");
            return ["custom", "other"];
          case "Desktop.Info":
            return { version: "test", arch: "arm64", platform: "darwin" };
          case "Desktop.SetTheme":
            return first;
          case "Chat.Invoke.conversation.create":
            localStorage.removeItem("fresh");
            return {
              conversation: threads[0],
              selectedPath: [],
              siblings: [],
              cursorSeq: 0,
              composer: { draft: "", attachments: [] },
            };
          case "Chat.Query.conversation.list": {
            const pendingFiles = Number(localStorage.getItem("pending") ?? "0");
            if (localStorage.getItem("fresh")) return { items: [], pendingFiles };
            if (delivery())
              return {
                pendingFiles,
                items: [
                  ...threads,
                  { ...threads[1], id: "conv_target", title: "项目进度", botId: "peer" },
                  { ...threads[1], id: "conv_source", title: "原始资料" },
                ],
              };
            return {
              pendingFiles,
              items: [...threads]
                .sort((a, b) => {
                  if (a.pinnedAt && !b.pinnedAt) return -1;
                  if (!a.pinnedAt && b.pinnedAt) return 1;
                  if (a.pinnedAt && b.pinnedAt) return b.pinnedAt.localeCompare(a.pinnedAt);
                  return 0;
                })
                .map((t) =>
                  active && t.id === "Alpha" ? { ...t, activeStatus: "waiting_approval" } : t,
                ),
            };
          }
          case "Chat.Query.messages.search": {
            const input = first as { query: string; botId?: string };
            calls.push("search:" + (input.botId ?? "") + ":" + input.query);
            return threads
              .filter((t) => !input.botId || t.botId === input.botId)
              .map((t) => ({
                messageId: "hit-" + t.id,
                conversationId: t.id,
                conversationTitle: t.title,
                botId: t.botId,
                role: "assistant",
                snippet: "Matched " + input.query + " in " + t.title,
                createdAt: t.lastActivityAt,
              }));
          }
          case "Chat.Invoke.conversation.update": {
            const input = first as { conversationId: string; title?: string; pinned?: boolean };
            const target = threads.find((t) => t.id === input.conversationId);
            if (!target) throw Error("chat.conversation_not_found");
            if (input.title !== undefined) target.title = input.title.trim();
            if (input.pinned !== undefined)
              target.pinnedAt = input.pinned ? new Date().toISOString() : undefined;
            return { ...target };
          }
          case "Chat.BulkDeleteConversations": {
            const input = first as { conversationIds: string[] };
            const deletedIds: string[] = [];
            const skippedActiveIds: string[] = [];
            for (const id of input.conversationIds) {
              if (active && id === "Alpha") {
                skippedActiveIds.push(id);
                continue;
              }
              const idx = threads.findIndex((t) => t.id === id);
              if (idx >= 0) {
                threads.splice(idx, 1);
                deletedIds.push(id);
              }
            }
            return { deletedIds, skippedActiveIds, pendingFiles: 0 };
          }
          case "Chat.Invoke.conversation.intent": {
            const input = first as {
              currentId: string;
              targetId: string;
              providerId: string;
              modelId: string;
              task: string;
            };
            if (
              input.currentId !== "Alpha" ||
              input.providerId !== "demo" ||
              input.modelId !== (localStorage.getItem("expected-router") ?? "custom") ||
              input.targetId !== "conv_550e8400-e29b-41d4-a716-446655440000" ||
              input.task.includes("conv_")
            )
              throw Error("wrong intent input");
            if (input.task === "等一下") {
              await new Promise<void>((resolve) =>
                window.addEventListener("release-intent", () => resolve(), { once: true }),
              );
              calls.push("old-intent-finished");
              return "send";
            }
            if (input.task.includes("暂时断网")) throw Error("offline");
            if (["提炼重点", "总结", "总结要点"].includes(input.task)) return "quote";
            if (["替我问问那边", "把总结交给那边"].includes(input.task)) return "send";
            return "ask";
          }
          case "Chat.Query.conversation.preview": {
            const id = (first as { conversationId: string }).conversationId;
            if (id.endsWith("0009"))
              throw Error("STORAGE_UNAVAILABLE: chat.conversation_not_found");
            if (id.endsWith("0003")) {
              await new Promise<void>((resolve) => {
                window.addEventListener("release-preview", () => resolve(), { once: true });
              });
              calls.push("old-preview-finished");
            }
            return {
              id,
              title: id.endsWith("0003") ? "过期请求" : "迭代记录",
              botName: "资料员",
              excerpt: id.endsWith("0002") ? "" : "周四确认交付日期。",
              busy: id.endsWith("0004"),
            };
          }
          case "Chat.Query.conversation.get": {
            const { conversationId, withComposer } = first as ConversationLookup;
            const composer = withComposer
              ? {
                  draft: localStorage.getItem("draft:" + String(conversationId)) ?? "",
                  attachments: [...attachments],
                }
              : undefined;
            if (conversationId === "Alpha" && chatProposal)
              return {
                composer,
                conversation: {
                  ...threads[0],
                  selectionRevision: 2,
                  activeLeafMessageId: "review-note",
                },
                scheduleProposalId: chatProposal,
                cursorSeq: 0,
                selectedPath: [
                  {
                    id: "question",
                    role: "user",
                    completionState: "complete",
                    parts: [{ kind: "text", content: conversionRequest }],
                  },
                  {
                    id: "review-note",
                    role: "assistant",
                    producingRunId: "proposal-run",
                    completionState: "complete",
                    parts: [{ kind: "text", content: "已生成定时草案。确认后才会创建任务。" }],
                  },
                ],
              };
            if (conversationId === "Alpha" && localStorage.getItem("limited-attempts")) {
              const question = {
                id: "q",
                role: "user",
                completionState: "complete",
                parts: [{ kind: "text", content: "请整理这组示例数据" }],
              };
              const answer = {
                id: "a",
                role: "assistant",
                producingRunId: "recovered",
                completionState: "complete",
                createdAt: "2026-12-17T01:04:00Z",
                parts: [{ kind: "text", content: "整理完成" }],
              };
              const recovered = calls.includes("retry:demo:custom");
              return {
                composer,
                conversation: threads[0],
                cursorSeq: 0,
                selectedPath: recovered ? [question, answer] : [question],
                unattachedTerminalRuns: [1, 2, 3].map((n) => ({
                  inputMessageId: "q",
                  id: "r" + n,
                  providerId: "demo",
                  modelId: "custom",
                  status: "failed",
                  errorCode: "PROVIDER_UNAVAILABLE",
                  createdAt: `2026-12-17T01:0${n}:00Z`,
                })),
                outputLimits: { r3: 4096 },
                toolEvents: [
                  {
                    runId: "r1",
                    seq: 2,
                    kind: "tool.requested",
                    payload: { callId: "s", toolName: "web_search", displaySummary: "历史搜索" },
                  },
                  {
                    runId: "r1",
                    seq: 3,
                    kind: "tool.finished",
                    payload: { callId: "s", toolName: "web_search", status: "completed" },
                  },
                  { runId: "r3", seq: 2, kind: "run.usage", payload: { input: 662, output: 4096 } },
                ],
              };
            }
            if (conversationId === "Alpha" && localStorage.getItem("delta-seq")) {
              const seq = Number(localStorage.getItem("delta-seq"));
              return {
                composer,
                conversation: {
                  ...threads[0],
                  activeLeafMessageId: "stream",
                  selectionRevision: 3,
                },
                selectedPath: [
                  {
                    id: "stream",
                    role: "assistant",
                    producingRunId: "live",
                    completionState: seq >= 7 ? "complete" : "pending",
                    parts: [{ kind: "text", content: "streaming".slice(0, seq + 2) }],
                  },
                ],
                cursorSeq: seq,
                activeRun: seq >= 7 ? undefined : { id: "live", status: "running", lastSeq: seq },
              };
            }
            if (team() && conversationId === "Beta")
              return {
                composer,
                conversation: { ...threads[1], botId: "peer" },
                cursorSeq: 0,
                delegatedFrom: "Alpha",
                selectedPath: [
                  {
                    id: "task",
                    role: "user",
                    completionState: "complete",
                    parts: [{ kind: "text", content: "核实文献日期" }],
                  },
                ],
              };
            return {
              composer,
              conversation: threads.find((t) => t.id === conversationId),
              cursorSeq: active && conversationId === "Alpha" ? (delivery() ? 1 : 2) : 0,
              selectedPath:
                team() && approved && conversationId === "Alpha"
                  ? [
                      {
                        id: "summary",
                        role: "assistant",
                        producingRunId: "live",
                        completionState: "complete",
                        parts: [{ kind: "text", content: "已汇总资料" }],
                      },
                    ]
                  : localStorage.getItem("answer")
                    ? [
                        ...(localStorage.getItem("question")
                          ? [
                              {
                                id: "question",
                                role: "user",
                                completionState: "complete",
                                parts: [
                                  { kind: "text", content: localStorage.getItem("question") },
                                ],
                              },
                            ]
                          : []),
                        {
                          id: "answer",
                          role: "assistant",
                          completionState: "complete",
                          producingRunId: "done",
                          parts: [{ kind: "text", content: localStorage.getItem("answer") }],
                        },
                      ]
                    : [],
              activeRun:
                active && conversationId === "Alpha"
                  ? { id: "live", status: "waiting_approval" }
                  : undefined,
              toolEvents: conversationId === "Alpha" && (active || approved) ? events() : [],
            };
          }
          case "Chat.StartRun": {
            if (localStorage.getItem("parallel-test")) {
              const { work, tokenLimit, webScope } = first as {
                work: unknown;
                tokenLimit: number;
                webScope: string;
              };
              localStorage.setItem(
                "parallel-start",
                JSON.stringify({ work, tokenLimit, webScope }),
              );
              return "done";
            }
            const cmd = first as {
              conversationId: string;
              content: string;
              clientRequestId: string;
              webScope?: string;
              providerId: string;
              modelId: string;
              intent: string;
              scheduleTimezone?: string;
            };
            if (
              cmd.intent === "send" &&
              cmd.content === conversionRequest &&
              localStorage.getItem("tools")
            ) {
              if (
                !cmd.scheduleTimezone ||
                cmd.modelId !== "custom" ||
                cmd.providerId !== "demo" ||
                !cmd.clientRequestId ||
                chatProposal
              )
                throw Error("wrong chat schedule");
              chatProposal = crypto.randomUUID();
              accepted = cmd.clientRequestId;
              localStorage.removeItem("draft:Alpha");
              return "proposal-run";
            }
            if (cmd.content === "北京天气如何" && cmd.scheduleTimezone)
              Reflect.set(window, "chatZone", cmd.scheduleTimezone);
            if (cmd.intent === "regenerate") {
              if (
                localStorage.getItem("limited-attempts") &&
                (first as { targetMessageId: string }).targetMessageId !== "q"
              )
                throw Error("wrong input message");
              calls.push("retry:" + cmd.providerId + ":" + cmd.modelId);
              return "done";
            }
            if (
              !cmd.clientRequestId ||
              cmd.conversationId !== "Alpha" ||
              (delivery()
                ? cmd.content !== localStorage.getItem("expectedAddress")
                : team()
                  ? !cmd.content.includes("「资料员」")
                  : cmd.content !== "line 1\nline 2" && cmd.content !== "北京天气如何")
            )
              throw Error("wrong intent");
            if (localStorage.getItem("conflicting-receipt")) {
              // The ID exists, but it belongs to a different intent.
              accepted = cmd.clientRequestId;
              throw Error("REQUEST_CONFLICT: chat.request_conflict");
            }
            calls.push(cmd.webScope ?? "send");
            if (calls.at(-1) === "") calls[calls.length - 1] = "send";
            if (localStorage.getItem("uncertain-send")) {
              const id = localStorage.getItem("uncertain-send");
              if (id === "first") {
                localStorage.setItem("uncertain-send", cmd.clientRequestId);
                throw Error("lost response");
              }
              if (id !== cmd.clientRequestId) throw Error("changed request id");
            }
            if (localStorage.getItem("hold-send")) {
              await new Promise<void>((resolve) => Object.assign(window, { releaseSend: resolve }));
            }
            active = true;
            accepted = cmd.clientRequestId;
            localStorage.removeItem("draft:Alpha");
            if (localStorage.getItem("drop")) throw Error("lost acknowledgment");
            return "live";
          }
          case "Chat.Query.run.receipt":
            return (first as RunReceiptQuery).clientRequestId === accepted ? "live" : "";
          case "Chat.ReadRunPage": {
            if (first === "live" && localStorage.getItem("delta-seq")) {
              const lastSeq = Number(localStorage.getItem("delta-seq"));
              const seq = Number(args[1]) + 1;
              // Single-row pages force a second read even if both wakeups arrived together.
              const delta = "streaming".charAt(seq + 1);
              return {
                lastSeq,
                events:
                  seq <= lastSeq && seq <= 5
                    ? [
                        {
                          runId: "live",
                          seq,
                          kind: "message.appended",
                          payload: btoa(JSON.stringify({ messageId: "stream", delta })),
                        },
                      ]
                    : [],
                selectionRevision: 3,
                status: lastSeq >= 7 ? "completed" : "running",
                reset: seq === 6 && lastSeq === 6,
              };
            }
            const rows = events().filter((ev) => ev.seq > Number(args[1]));
            return {
              events: rows,
              lastSeq: events().at(-1)?.seq ?? 0,
              selectionRevision: threads.find((t) => t.id === "Alpha")?.selectionRevision,
              status: active ? "waiting_approval" : "completed",
              reset: false,
            };
          }
          case "Chat.ResolveToolApproval": {
            const cmd = first as {
              runId: string;
              callId: string;
              choice: string;
              capabilities: string[];
            };
            if (
              team() &&
              cmd.runId === "live" &&
              cmd.callId === "delegate" &&
              cmd.choice === "allow_once"
            ) {
              approved = true;
              active = false;
              return;
            }
            if (
              cmd.runId !== "live" ||
              cmd.callId !== "c1" ||
              !cmd.capabilities.includes("fetch_content")
            )
              throw Error("wrong call");
            calls.push(cmd.choice);
            approved = true;
            active = false;
            return;
          }
          case "Chat.Invoke.attachment.add": {
            const cmd = first as { conversationId: string; name: string };
            if (cmd.conversationId !== "Alpha") throw Error("wrong thread");
            const item = { id: "file", name: cmd.name };
            attachments.push(item);
            return item;
          }
          case "Chat.Invoke.attachment.remove":
            if (
              (first as { conversationId: string }).conversationId !== "Alpha" ||
              (first as { attachmentId: string }).attachmentId !== "file"
            )
              throw Error("wrong file");
            attachments.length = 0;
            return { pendingFiles: 0 };
          case "Bots.ListBots":
            if (!botLoaded) {
              bot.webSearch = bot.fetchContent = !!localStorage.getItem("autoWeb");
              botLoaded = true;
            }
            return team() ? members() : [{ ...bot }];
          case "Bots.SetPartnership":
            if (!team() || first !== "bot" || args[1] !== "peer") throw Error("wrong pair");
            paired = !!args[2];
            return members();
          case "Bots.GetDelegation":
            if (first !== "live" || args[1] !== "delegate") throw Error("wrong delegation");
            return approved
              ? { conversationId: delivery() === "reference" ? "" : "Beta", status: "completed" }
              : {
                  task:
                    delivery() && delivery() !== "session"
                      ? "摘录内容 · 核实文献日期"
                      : "核实文献日期",
                  status: "pending",
                };
          case "Bots.ListMemories":
            return localStorage.getItem("saved-memory")
              ? [{ id: "old-note", content: "文档默认使用英文" }]
              : [];
          case "Bots.SetBotWebPermission":
          case "Bots.SetBotScheduledWebPermission": {
            const cmd = first as { botId: string; capability: string; enabled: boolean };
            if (cmd.botId !== "bot" || !["web_search", "fetch_content"].includes(cmd.capability))
              throw Error("wrong grant");
            if (localStorage.getItem("deny-permission")) throw Error("test failure");
            const scheduled = method === "Bots.SetBotScheduledWebPermission";
            if (cmd.capability === "web_search")
              bot[scheduled ? "scheduledWebSearch" : "webSearch"] = cmd.enabled;
            else bot[scheduled ? "scheduledFetchContent" : "fetchContent"] = cmd.enabled;
            return { ...bot };
          }
          case "Providers.CheckSearchSource":
            if (args.length !== 1 || first !== searchSettings.primary)
              throw Error("unexpected source");
            if (first === "duckduckgo") throw Error("TOOL_DENIED: tools.disallowed_destination");
            return 5;
          case "Providers.GetSearchSettings":
            return { ...searchSettings };
          case "Providers.SaveSearchSettings": {
            const cmd = first as {
              primary: string;
              fallback: string;
              searxUrl: string;
              braveKey: string;
              tavilyKey: string;
              removeBraveKey: boolean;
              removeTavilyKey: boolean;
            };
            searchSettings = {
              primary: cmd.primary,
              fallback: cmd.fallback,
              searxUrl: cmd.searxUrl,
              customDuckDuckGo: false,
              hasBraveKey: !cmd.removeBraveKey && (!!cmd.braveKey || searchSettings.hasBraveKey),
              hasTavilyKey:
                !cmd.removeTavilyKey && (!!cmd.tavilyKey || searchSettings.hasTavilyKey),
            };
            return { ...searchSettings };
          }
          case "Providers.SaveProvider": {
            const input = first as {
              id?: string;
              displayName: string;
              endpoint: string;
              apiKey: string;
            };
            if (input.id) {
              if (input.id !== "demo" || input.endpoint !== "https://example.invalid/v1")
                throw Error("wrong provider");
              localStorage.removeItem("key-missing");
            }
            if (!input.displayName || !input.apiKey) throw Error("incomplete provider");
            localStorage.setItem("connected", "1");
            return { id: "demo", displayName: "Demo", hasCredential: true };
          }
          case "Providers.ListProviders":
            if (localStorage.getItem("fresh") && !localStorage.getItem("connected"))
              return [{ id: "fixture", displayName: "Fixture", builtIn: true }];
            return [
              { id: "fixture", displayName: "Fixture", builtIn: true },
              {
                id: "demo",
                displayName: "Demo",
                endpoint: "https://example.invalid/v1",
                credentialUnavailable: !!localStorage.getItem("key-unavailable"),
                hasCredential:
                  !localStorage.getItem("key-missing") && !localStorage.getItem("key-unavailable"),
              },
            ];
          case "Providers.EnableModelTools":
            if (args.length !== 2 || first !== "demo" || args[1] !== "custom")
              throw Error("unexpected probe parameters");
            if (localStorage.getItem("reject-tools"))
              throw Error("UNSUPPORTED_CAPABILITY: provider.tools_check_failed");
            localStorage.setItem("tools", "1");
            return {
              providerId: first,
              modelId: args[1],
              capabilities: { toolCalls: true, contextWindow: 32768, maxOutputTokens: 0 },
              capabilityRevision: "configured",
            };
          case "Chat.Query.run.capabilities": {
            if (localStorage.getItem("capabilities-unavailable"))
              throw Error("PROVIDER_UNAVAILABLE: provider.not_configured");
            const { botId, providerId, modelId, scheduleTimezone } = first as {
              botId: string;
              providerId: string;
              modelId: string;
              scheduleTimezone?: string;
            };
            if (!members().some((member) => member.id === botId) || "draft" in (first as object))
              throw Error("invalid capability lookup");
            Reflect.set(window, "capabilityBot", botId);
            const toolCalls = !!localStorage.getItem("tools") || modelId === "search-model";
            const web = toolCalls && !localStorage.getItem("no-web-tools");
            const proposals = toolCalls && providerId !== "fixture";
            const access = (granted: boolean) =>
              !web ? "unavailable" : granted ? "granted" : "requires_approval";
            return {
              model: {
                providerId,
                modelId,
                capabilityRevision: "text-fallback",
                capabilities: {
                  contextWindow: 32768,
                  maxOutputTokens: Number(localStorage.getItem("saved-output") ?? 0),
                  toolCalls,
                },
              },
              capabilities: {
                proposals: {
                  schedule:
                    proposals && !!scheduleTimezone && !localStorage.getItem("no-schedule-tool"),
                  memory: proposals,
                },
                tools: {
                  webSearch: access(bot.webSearch),
                  webFetch: access(bot.fetchContent),
                  delegation: toolCalls && paired ? "requires_approval" : "unavailable",
                },
              },
            };
          }
          case "Providers.InspectModel":
            if (localStorage.getItem("key-locked"))
              throw Error("STORAGE_UNAVAILABLE: provider.keychain_locked");
            return { contextWindow: 65536, maxOutputTokens: 8192, toolCalls: true };
          case "Providers.SaveModelSettings": {
            const m = first as {
              providerId: string;
              modelId: string;
              toolCalls: boolean;
              tokenCounter?: string;
              contextWindow: number;
              maxOutputTokens: number;
            };
            if (
              m.modelId !== "custom" ||
              m.providerId !== "demo" ||
              m.contextWindow !== 65536 ||
              m.tokenCounter !== "cl100k_base" ||
              !m.toolCalls
            )
              throw Error("wrong model");
            localStorage.setItem("saved-output", String(m.maxOutputTokens));
            return { ...m, capabilities: m, capabilityRevision: "configured" };
          }
          case "Schedules.Invoke.notifications":
            notifications = Boolean(first);
            return notifications;
          case "Schedules.Query.overview": {
            const status = cancelled ? "cancelled" : "running";
            const { expanded } = first as { expanded: string[] };
            const previous = notifications;
            if (localStorage.getItem("hold-overview")) {
              localStorage.removeItem("hold-overview");
              await new Promise<void>((resolve) =>
                Object.assign(window, { releaseOverview: resolve }),
              );
            }
            return {
              notifications: previous,
              items: [
                ...(scheduleReceipt ? [scheduleItem()] : []),
                {
                  id: "s1",
                  name: "Daily",
                  action: "legacy",
                  state: "active",
                  revision: 1,
                  enabled: true,
                  cronExpr: "* * * * *",
                  timezone: "UTC",
                  latestStatus: status,
                  history: expanded.includes("s1")
                    ? [
                        {
                          id: "once",
                          scheduleId: "s1",
                          runId: "run",
                          status,
                          scheduledFor: new Date().toISOString(),
                        },
                      ]
                    : [],
                },
                ...Array.from(
                  { length: localStorage.getItem("many-schedules") ? 49 : 0 },
                  (_, index) => ({
                    id: "extra-" + index,
                    name: "Fixture " + index,
                    action: "legacy",
                    state: "paused",
                    revision: 1,
                    enabled: false,
                    cronExpr: "0 9 * * *",
                    timezone: "UTC",
                    latestStatus: "completed",
                  }),
                ),
              ],
            };
          }
          case "Schedules.Invoke.occurrence.stop": {
            const { occurrenceId, runId } = first as { occurrenceId: string; runId: string };
            if (occurrenceId !== "once" || runId !== "run") throw Error("wrong occurrence");
            cancelled = true;
            return;
          }
          case "Account.SignIn":
          case "Account.SignUp":
            if (localStorage.getItem("deny-credential"))
              throw Error("STORAGE_UNAVAILABLE: account.session_save_failed");
            if (method === "Account.SignUp" && localStorage.getItem("duplicate"))
              throw Error("INVALID_CREDENTIALS: account.email_in_use");
            if (method === "Account.SignUp" && localStorage.getItem("mail"))
              throw Error("account.verify_email");
            if (localStorage.getItem("reject-login")) throw Error("account.invalid_credentials");
            localStorage.removeItem("signed-out");
            return account;
          case "Account.Session":
            if (localStorage.getItem("locked-keychain"))
              throw Error("STORAGE_UNAVAILABLE: account.session_read_failed");
            if (localStorage.getItem("offline")) throw Error("account.service_unavailable");
            if (localStorage.getItem("hold-session")) {
              await new Promise<void>((resolve) =>
                Object.assign(window, { releaseSession: resolve }),
              );
            }
            return localStorage.getItem("signed-out")
              ? null
              : { ...account, workspaceId: localStorage.getItem("owner") ?? "one" };
          case "Account.SignOut":
            if (localStorage.getItem("hold-sign-out")) {
              await new Promise<void>((resolve) =>
                Object.assign(window, { releaseSignOut: resolve }),
              );
            }
            localStorage.setItem("signed-out", "1");
            if (localStorage.getItem("fail-out")) {
              localStorage.setItem("blocked", "1");
              return { localRemoved: false, remoteRevoked: false, restartBlocked: true };
            }
            return { localRemoved: true, remoteRevoked: false };
          case "Account.SyncPreferences": {
            const cmd = first as {
              action: string;
              accountId: string;
              operationId?: string;
              expectedRevision: number;
              theme?: string;
            };
            if (cmd.accountId !== account.id) throw Error("wrong account");
            if (cmd.action === "put" && cmd.theme === "dark") pending = true;
            if (cmd.action === "local" && cmd.operationId === "op" && cmd.expectedRevision === 2) {
              saved = true;
              pending = false;
            }
            return {
              offline: pending && cmd.action === "put",
              pending: pending ? { operationId: "op", kind: "put", theme: "dark" } : undefined,
              conflict: pending && cmd.action === "refresh",
              confirmed: saved
                ? { synced: true, theme: "dark", revision: 3 }
                : { synced: true, theme: "light", revision: 2 },
            };
          }
          default:
            throw Error("Unexpected bridge method " + method);
        }
      },
    };
    Object.assign(window, { mygo: runtime });
  });
}

test("E01/E04 browser preview persists appearance without the bridge", async ({ page }) => {
  await page.route("**/api/auth/capabilities**", (route) =>
    route.fulfill({ json: { emailCodes: false } }),
  );
  await page.route("**/api/auth/get-session**", (route) => route.fulfill({ json: null }));
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("密码")).toBeVisible();
  await expect(page.getByText("浏览器预览")).toBeVisible();
  for (const [width, height] of [
    [1000, 680],
    [480, 440],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole("heading", { name: "Kipivo", exact: true })).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(3);
    await expect(page.locator('button[type="submit"]')).toBeInViewport();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  await page.getByRole("radio", { name: "深色" }).check({ force: true });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("radio", { name: "深色" })).toBeChecked();
});

test("E19 browser signs up, restores, signs out and logs back in through the local API", async ({
  page,
}) => {
  test.skip(process.env.KIPIVO_E2E_TEST_API !== "1", "Requires the isolated kipivo_test API");
  const email = crypto.randomUUID() + "@example.com";
  const password = crypto.randomUUID();
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("昵称").fill("Preview");
  const enterCredentials = async () => {
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.locator('button[type="submit"]').click();
    await expect(page.getByText("账号设置", { exact: true })).toBeVisible();
    await expect(page).toHaveURL("/");
    await expect(page.getByLabel("本地对话")).toHaveCount(0);
  };
  await enterCredentials();
  await page.reload();
  await page.getByText("账号设置", { exact: true }).click();
  await page.getByText("退出登录").click();
  await expect(page.getByLabel("密码")).toBeVisible();
  await page.reload();
  await enterCredentials();
});

test("E19 no workspace calls before session verification and successful login", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("signed-out", "1");
    localStorage.setItem("hold-session", "1");
    localStorage.setItem("reject-login", "1");
  });
  await page.goto("/");
  await page.waitForFunction(() => typeof Reflect.get(window, "releaseSession") === "function");
  await expect(page.getByText("正在检查登录状态…")).toBeVisible();
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => {
    localStorage.removeItem("hold-session");
    Reflect.get(window, "releaseSession")();
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("返回首页")).toHaveCount(0);
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/login-gate.png" });
  await page.getByLabel("邮箱").fill("test@example.invalid");
  await page.getByLabel("密码").fill("test-secret");
  const submit = page.locator('button[type="submit"]');
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("邮箱或密码不正确");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("reject-login"));
  await page.getByLabel("密码").fill("test-secret");
  await submit.click();
  await expect(page).toHaveURL("/");
  await expect(page.getByText("Alpha", { exact: true })).toBeVisible();
});

test("E19 an unavailable service cannot unlock a cold start, retry restores a valid session", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("offline", "1"));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("暂时无法验证");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("offline"));
  await page.getByText("重新检查登录状态").click();
  await expect(page.getByLabel("本地对话")).toBeVisible();
});

test("E19 a denied Keychain read keeps the workspace closed until retry", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("locked-keychain", "1"));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("解锁钥匙串");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("locked-keychain"));
  await page.getByRole("button", { name: "重新检查登录状态", exact: true }).click();
  await expect(page.getByLabel("本地对话")).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem("locked-keychain", "1");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("alert")).toContainText("解锁钥匙串");
});

test("E19 a revoked session closes the workspace on focus", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await expect(page.getByText("Alpha", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem("signed-out", "1");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("登录已失效");
});

test("E08 navigate without mixing drafts", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  const box = page.getByLabel("消息输入框");
  await page.getByText("Alpha", { exact: true }).click();
  await box.fill("first");
  await page.getByText("返回列表").click();
  await page.getByText("Beta", { exact: true }).click();
  await expect(box).toHaveValue("");
  await box.fill("second");
  await page.getByText("返回列表").click();
  await page.getByText("Alpha", { exact: true }).click();
  await expect(box).toHaveValue("first");
  const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(calls.filter((name) => name === "Chat.Query.conversation.get")).toHaveLength(3);
  expect(calls.filter((name) => name === "Chat.Query.conversation.list")).toHaveLength(1);
  expect(calls.filter((name) => name === "Schedules.TakeFocus")).toHaveLength(1);
  expect(calls).not.toContain("Chat.LoadDraft");
  expect(calls).not.toContain("Chat.ListAttachments");
});

test("E09 review model metadata and persist the exact selection", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  await page.getByLabel("选择模型服务").selectOption("demo");
  await page.getByLabel("模型名称").fill("custom");
  await page.getByText(/模型能力 ·/).click();
  const output = page.getByLabel("最大输出", { exact: true });
  await expect(output).toHaveValue("");
  await expect(output).toHaveAttribute("placeholder", "自动");
  await page.getByText("从服务读取").click();
  await expect(page.getByLabel("上下文窗口")).toHaveValue("65536");
  await expect(page.getByText(/服务声明最大输出 8192/)).toBeVisible();
  await expect(output).toHaveValue("");
  await expect(page.getByLabel("支持工具调用")).toBeChecked();
  await page.getByLabel("离线 Token 计数").selectOption("cl100k_base");
  await page.getByText("保存模型设置").click();
  await expect(page.getByText(/已保存，新对话/)).toBeVisible();
  const saved = () => page.evaluate(() => localStorage.getItem("saved-output"));
  expect(await saved()).toBe("0");
  for (const invalid of ["0", "-1", "1.5", "65280"]) {
    await output.fill(invalid);
    await expect(page.getByText("保存模型设置")).toBeDisabled();
  }
  await output.fill("4096");
  await page.getByText("从服务读取").click();
  await expect(output).toHaveValue("4096");
  await page.getByText("保存模型设置").click();
  await expect.poll(saved).toBe("4096");
  await page.getByRole("button", { name: "恢复自动" }).click();
  await expect(output).toHaveValue("");
  await page.getByText("保存模型设置").click();
  await expect.poll(saved).toBe("0");
});

for (const [label, choice] of [
  ["本轮允许", "allow_run"],
  ["仅允许此次", "allow_once"],
] as const) {
  test("E10/E13/E14/E16 submit once and approve " + choice, async ({ page }) => {
    await installBridge(page);
    await page.goto("/");
    await page.getByText("Alpha", { exact: true }).click();
    const box = page.getByLabel("消息输入框");
    await box.fill("line 1");
    await box.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await box.press("Shift+Enter");
    await box.pressSequentially("line 2");
    await box.press("Enter");
    const timeline = page.getByLabel("工具调用记录");
    await expect(timeline.locator(":scope > li")).toHaveCount(2);
    await expect(timeline.locator(":scope > li").first()).toContainText("网页搜索");
    await expect(timeline.getByRole("link", { name: "Source" })).toHaveAttribute(
      "href",
      "https://example.com/",
    );
    await timeline.getByText(label).click();
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, "testCalls")))
      .toEqual(["send", choice]);
  });
}

test("E15 chat and scheduled grants can be changed independently", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Bot · Test" }).click();
  await page.getByRole("button", { name: "管理联网" }).click();
  const interactive = page.getByRole("switch", { name: "聊天自动搜索网页" });
  const scheduled = page.getByRole("switch", { name: "定时任务允许搜索网页" });
  await interactive.click();
  await expect(interactive).toBeChecked();
  await expect(scheduled).not.toBeChecked();
  await scheduled.click();
  await expect(scheduled).toBeChecked();
  await interactive.click();
  await expect(scheduled).toBeChecked();
  await expect(interactive).not.toBeChecked();
  const fetch = page.getByRole("switch", { name: "聊天自动读取公开网页" });
  const scheduledFetch = page.getByRole("switch", { name: "定时任务允许读取公开网页" });
  await fetch.click();
  await expect(fetch).toBeChecked();
  await expect(scheduledFetch).not.toBeChecked();
  await page.evaluate(() => localStorage.setItem("deny-permission", "1"));
  await scheduledFetch.click();
  await expect(page.getByRole("alert")).toContainText("保存联网权限失败");
  await expect(scheduledFetch).not.toBeChecked();
  await expect(fetch).toBeChecked();
  await expect(scheduled).toBeChecked();
});

test("E17 remove an imported text attachment", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "sample.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("synthetic"),
  });
  const remove = page.getByLabel("移除附件 sample.txt");
  page.once("dialog", (dialog) => dialog.dismiss());
  await remove.click();
  await expect(remove).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test("E19 sign out hides account data immediately and waits for cleanup before login", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("hold-sign-out", "1"));
  await page.goto("/");
  await page.getByText("账号设置").click();
  await page.getByText("退出登录").click();
  await page.waitForFunction(() => typeof Reflect.get(window, "releaseSignOut") === "function");
  await expect(page.getByLabel("云端偏好同步")).toHaveCount(0);
  await expect(page.getByText("one@example.invalid")).toHaveCount(0);
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  await expect(page.getByText("正在检查登录状态…")).toBeVisible();
  const password = page.locator('input[type="password"]');
  await expect(password).toHaveCount(0);
  await page.evaluate(() => Reflect.get(window, "releaseSignOut")());
  await expect(password).toBeVisible();
  await expect(password).toBeEnabled();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
});

const scheduleText = "2分钟后发我下当前的时间";
async function scheduleChat(page: Page, model = false) {
  await installBridge(page);
  if (model)
    await page.addInitScript(() =>
      localStorage.setItem("com.kipivo.desktop.default-model.one", "demo:custom"),
    );
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const input = page.getByLabel("消息输入框");
  const card = page.getByRole("region", { name: "定时任务预览" });
  const manual = page.getByRole("button", { name: "手动设置定时任务" });
  const actions = async () =>
    (await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"))).filter(
      (name) =>
        name === "Chat.StartRun" ||
        name.startsWith("Schedules.Invoke.") ||
        name === "Schedules.Query.proposal" ||
        name === "Schedules.Query.resolve" ||
        name === "Schedules.Query.review" ||
        name === "Schedules.Query.receipt",
    );
  return { input, card, manual, actions };
}

test("Intent model is workspace-local, optional and separate from chat and scheduled execution", async ({
  page,
}) => {
  const { input, card, actions } = await scheduleChat(page, true);
  const settings = page.getByRole("button", { name: "模型", exact: true });
  await settings.click();
  const panel = page.getByRole("dialog");
  await panel.getByRole("button", { name: "单独设置" }).click();
  await panel.getByLabel("意图识别 · 模型名称").fill("router:small");
  await panel.getByRole("button", { name: "保存识别模型" }).click();
  await expect(panel.getByText("Demo · router:small")).toBeVisible();
  await expect(panel.getByLabel("模型名称", { exact: true })).toHaveValue("custom");
  await panel.getByRole("button", { name: "关闭设置" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await input.fill("两分钟后告诉我200日元是多少人民币");
  await input.press("Enter");
  await expect(card.getByRole("alert")).toContainText("切换到支持工具调用的模型");
  expect(await page.evaluate(() => Reflect.get(window, "lastRoutingModel"))).toEqual({
    providerId: "demo",
    modelId: "router:small",
  });
  expect(await actions()).toEqual(["Schedules.Invoke.translate"]);
  await settings.click();
  await panel.getByRole("button", { name: "跟随当前模型" }).click();
  await panel.getByRole("button", { name: "关闭设置" }).click();
  await expect(card).toHaveCount(0);
  await input.fill("两分钟后提醒我喝水");
  await input.press("Enter");
  await expect(card).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "lastRoutingModel"))).toBeNull();
  expect(await actions()).toEqual(["Schedules.Invoke.translate", "Schedules.Invoke.translate"]);
});

test("Web setup keeps the live question and grants, then sends exactly once", async ({ page }) => {
  const { input, card, actions } = await scheduleChat(page, true);
  await input.fill("北京天气如何");
  await input.press("Enter");
  const prompt = page.getByRole("group", { name: "实时查询" });
  await expect(prompt).toContainText("最新资料");
  await expect(card).toHaveCount(0);
  await expect(input).toHaveValue("北京天气如何");
  await prompt.getByRole("button", { name: "设置联网" }).click();
  const panel = page.getByRole("dialog", { name: "联网搜索" });
  await expect(panel.getByText("搜索源 · DuckDuckGo")).toBeVisible();
  const calls = async () =>
    (await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"))).filter((name) =>
      /EnableModelTools|CheckSearchSource|Permission|SaveSearchSettings|SaveModelSettings/.test(
        name,
      ),
    );
  expect(await calls()).toEqual([]);
  if (process.env.KIPIVO_WEB_CAPTURE)
    await page.screenshot({ path: process.env.KIPIVO_WEB_CAPTURE + "/setup.png" });
  await panel.getByRole("button", { name: "检测并开启" }).click();
  await expect(panel).toContainText("已验证并开启工具调用");
  await expect(panel.getByRole("switch", { name: "定时任务允许搜索网页" })).not.toBeChecked();
  expect(await calls()).toEqual(["Providers.EnableModelTools"]);
  await panel.getByRole("button", { name: "测试搜索源" }).click();
  await expect(panel).toContainText("非公网地址");
  await panel.getByLabel("首选搜索源").selectOption("bing");
  await panel.getByLabel("备用搜索源").selectOption("none");
  await panel.getByRole("button", { name: "保存搜索设置" }).click();
  await expect(panel).toContainText("已关闭备用源");
  await panel.getByRole("button", { name: "收起", exact: true }).click();
  await panel.getByRole("button", { name: "测试搜索源" }).click();
  await expect(panel).toContainText("必应 Bing 返回了 5 条有效结果");
  await expect(panel.getByRole("switch", { checked: true })).toHaveCount(0);
  expect(await calls()).toEqual([
    "Providers.EnableModelTools",
    "Providers.CheckSearchSource",
    "Providers.SaveSearchSettings",
    "Providers.CheckSearchSource",
  ]);
  if (process.env.KIPIVO_WEB_CAPTURE)
    await page.screenshot({ path: process.env.KIPIVO_WEB_CAPTURE + "/verified.png" });
  await page.setViewportSize({ width: 480, height: 440 });
  await page.emulateMedia({ colorScheme: "dark" });
  await panel.getByRole("switch", { name: "定时任务允许搜索网页" }).scrollIntoViewIfNeeded();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (process.env.KIPIVO_WEB_CAPTURE)
    await page.screenshot({ path: process.env.KIPIVO_WEB_CAPTURE + "/narrow.png" });
  await panel.getByRole("button", { name: "关闭设置" }).click();
  await expect(input).toHaveValue("北京天气如何");
  await expect(prompt.getByRole("button", { name: "继续发送" })).toBeVisible();
  expect(await actions()).toEqual(["Schedules.Invoke.translate"]);
  await prompt.getByRole("button", { name: "继续发送" }).click();
  await expect(input).toHaveValue("");
  expect(await actions()).toEqual(["Schedules.Invoke.translate", "Chat.StartRun"]);
});

test("Web setup cancels on switch and handles a rejected probe without sending", async ({
  page,
}) => {
  const { input, actions } = await scheduleChat(page, true);
  await page.evaluate(() => localStorage.setItem("reject-tools", "1"));
  await input.fill("北京天气如何");
  await input.press("Enter");
  await page.getByRole("button", { name: "设置联网" }).click();
  const panel = page.getByRole("dialog", { name: "联网搜索" });
  const enable = panel.getByRole("button", { name: "检测并开启" });
  await enable.click();
  await expect(panel.getByRole("alert")).toContainText("切换模型");
  expect(await page.evaluate(() => localStorage.getItem("tools"))).toBeNull();
  await page.evaluate(() => localStorage.setItem("hold-read", "Providers.EnableModelTools"));
  await enable.click();
  await expect(panel.getByRole("button", { name: "取消检测" })).toBeVisible();
  await panel.getByRole("button", { name: "切换模型" }).click();
  const name = panel.getByLabel("模型名称");
  await name.fill("");
  await name.pressSequentially("search-model");
  await expect(name).toHaveValue("search-model");
  await expect
    .poll(() => page.evaluate<string[]>(() => Reflect.get(window, "testCalls")))
    .toContain("aborted:Providers.EnableModelTools");
  await expect(panel).toContainText("模型联网已开启");
  await panel.getByRole("button", { name: "关闭设置" }).click();
  await expect(input).toHaveValue("北京天气如何");
  await input.fill("line 1\nline 2");
  await expect(page.getByRole("group", { name: "实时查询" })).toHaveCount(0);
  expect(await actions()).toEqual(["Schedules.Invoke.translate"]);
});

test("Web-ready chat needs no manual mode, live results link back to web settings", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("tools", "1"));
  const { input, actions, card } = await scheduleChat(page, true);
  await expect(page.getByRole("button", { name: "联网设置" })).toHaveText("联网前询问");
  await input.fill("两分钟后告诉我200日元是多少人民币");
  await input.press("Enter");
  await card.getByRole("button", { name: "确认定时" }).click();
  await expect(input).toHaveValue("");
  await page.evaluate(() => {
    localStorage.setItem("blocked-search", "1");
    window.dispatchEvent(new Event("fire-schedule"));
  });
  const results = page.getByRole("region", { name: "对话定时任务" });
  await expect(results).toContainText("非公网地址");
  await results.getByRole("button", { name: "检查联网设置" }).click();
  await expect(page.getByRole("dialog", { name: "联网搜索" })).toBeVisible();
  await page.getByRole("button", { name: "关闭设置" }).click();
  await input.fill("北京天气如何");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(await actions()).toEqual([
    "Chat.StartRun",
    "Schedules.Query.proposal",
    "Schedules.Invoke.create",
    "Chat.StartRun",
  ]);
  expect(await page.evaluate(() => Reflect.get(window, "chatZone"))).toBeTruthy();
});

test("An unavailable capability catalog leaves local reminders usable without contacting a router", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("capabilities-unavailable", "1");
    localStorage.setItem("com.kipivo.desktop.intent-model.one", "demo:router:small");
  });
  const { input, card, actions } = await scheduleChat(page, true);
  await input.fill(scheduleText);
  await input.press("Enter");
  await expect(card).toContainText("本机报时");
  await expect(input).toHaveValue(scheduleText);
  expect(await actions()).toEqual(["Schedules.Query.resolve"]);
});

test("A fast send accepts schedule proposals without any web tools", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tools", "1");
    localStorage.setItem("no-web-tools", "1");
    localStorage.setItem("hold-read", "Chat.Query.run.capabilities");
  });
  const { input, card, actions } = await scheduleChat(page, true);
  await expect
    .poll(() => page.evaluate<string[]>(() => Reflect.get(window, "testCalls")))
    .toContain("started:Chat.Query.run.capabilities");
  await input.fill("两分钟后告诉我200日元是多少人民币");
  await input.press("Enter");
  await expect(card).toBeVisible();
  expect(await actions()).toEqual(["Chat.StartRun", "Schedules.Query.proposal"]);
});

test("A search grant cannot enable a missing schedule proposal tool", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tools", "1");
    localStorage.setItem("autoWeb", "1");
    localStorage.setItem("no-schedule-tool", "1");
  });
  const { input, actions } = await scheduleChat(page, true);
  await expect(page.getByRole("button", { name: "联网设置" })).toHaveText("自动联网");
  await input.fill("北京天气如何");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(await actions()).toEqual(["Schedules.Invoke.translate", "Chat.StartRun"]);
  expect(await page.evaluate(() => Reflect.get(window, "chatZone"))).toBeUndefined();
});

test("Changing Bots cancels the old capabilities read even for the same model", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("team", "1");
    localStorage.setItem("hold-read", "Chat.Query.run.capabilities");
  });
  const { actions } = await scheduleChat(page, true);
  const calls = () => page.evaluate<string[]>(() => Reflect.get(window, "testCalls"));
  await expect.poll(calls).toContain("started:Chat.Query.run.capabilities");
  await page.getByRole("button", { name: "Bot · Test" }).click();
  await page.getByLabel("选择当前 Bot").selectOption("peer");
  await expect.poll(calls).toContain("aborted:Chat.Query.run.capabilities");
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "capabilityBot"))).toBe("peer");
  expect(await actions()).toEqual([]);
});

test("Pi chat keeps the next draft while reviewing and dismissing a schedule", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tools", "1");
    localStorage.setItem("com.kipivo.desktop.intent-model.one", "demo:router:small");
  });
  const { input, card, actions } = await scheduleChat(page, true);
  await input.fill("两分钟后告诉我200日元是多少人民币");
  await input.press("Enter");
  await expect(card).toContainText("核对定时任务");
  await expect(input).toHaveValue("");
  await input.fill("先存下下一条草稿");
  await expect(card.getByRole("button", { name: "作为普通消息发送" })).toHaveCount(0);
  await card.getByRole("button", { name: "取消", exact: true }).click();
  await expect(input).toHaveValue("先存下下一条草稿");
  await expect(card).toHaveCount(0);
  expect(await actions()).toEqual([
    "Chat.StartRun",
    "Schedules.Query.proposal",
    "Schedules.Invoke.dismiss",
  ]);
});

test("Pi chat confirms the committed turn without consuming a new draft", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("tools", "1"));
  const { input, card, actions } = await scheduleChat(page, true);
  await input.fill("两分钟后告诉我200日元是多少人民币");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(card).toContainText("每次必须联网搜索");
  await input.fill("这条草稿需要保留");
  await card.getByRole("button", { name: "确认定时" }).click();
  await expect(card).toHaveCount(0);
  await expect(input).toHaveValue("这条草稿需要保留");
  expect(await actions()).toEqual([
    "Chat.StartRun",
    "Schedules.Query.proposal",
    "Schedules.Invoke.create",
  ]);
});

test("S01/S04/S16 confirm one local review, recover a lost receipt and share one literal result", async ({
  page,
}) => {
  const { input, card, actions } = await scheduleChat(page);
  await page.evaluate(() => localStorage.setItem("drop-schedule", "1"));
  await input.fill(scheduleText);
  await input.press("Enter");
  await expect(card).toContainText("本机报时");
  await expect(card).toContainText("执行时不调用模型");
  await expect(card).toContainText("UTC");
  await input.press("Enter");
  await expect(input).toHaveValue(scheduleText);
  expect(await actions()).toEqual(["Schedules.Query.resolve"]);
  await card.getByRole("button", { name: "确认定时" }).click();
  await expect(input).toHaveValue("");
  const results = page.getByRole("region", { name: "对话定时任务" });
  await expect(results).toContainText("下次执行");
  expect(await actions()).toEqual([
    "Schedules.Query.resolve",
    "Schedules.Invoke.create",
    "Schedules.Query.receipt",
  ]);
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith("kipivo.schedule.pending.")),
    ),
  ).toEqual([]);
  await input.fill("another draft");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("fire-schedule"));
    window.dispatchEvent(new Event("fire-schedule"));
  });
  await expect(results.getByText(/example\.invalid/)).toHaveCount(1);
  await expect(results).toContainText("结束于");
  await expect(results.getByRole("link")).toHaveCount(0);
  await expect(results.getByRole("button", { name: "标为已读" })).toBeVisible();
  await results.getByRole("button", { name: "管理定时任务" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("任务中心 · 1 未读");
  await dialog.getByRole("button", { name: "标为已读" }).click();
  await expect(dialog).toContainText("任务中心 · 0 未读");
  await dialog.getByRole("button", { name: "关闭设置" }).click();
  await expect(results.getByText("标为已读")).toHaveCount(0);
  await expect(input).toHaveValue("another draft");
});

test("S03 IME does not submit and an explicit chat bypass only sends once", async ({ page }) => {
  const { input, card, actions } = await scheduleChat(page, true);
  await input.fill("line 1\nline 2");
  await input.dispatchEvent("compositionstart");
  // The input method consumes the key. Playwright's press would insert
  // a literal newline because there is no OS composition session here.
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
  await input.dispatchEvent("compositionend");
  expect(await actions()).toEqual([]);
  await page.evaluate(() => localStorage.setItem("force-review", "1"));
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await card.getByText("取消", { exact: true }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("line 1\nline 2");
  await input.press("Enter");
  await card.getByRole("button", { name: "作为普通消息发送" }).click();
  await expect(input).toHaveValue("");
  expect(await actions()).toEqual([
    "Schedules.Invoke.translate",
    "Schedules.Invoke.translate",
    "Chat.StartRun",
  ]);
});

test("S03 a normal send classifies once and proceeds directly to chat", async ({ page }) => {
  const { input, card, actions } = await scheduleChat(page, true);
  await input.fill("line 1\nline 2");
  expect(await actions()).toEqual([]);
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(card).toHaveCount(0);
  expect(await actions()).toEqual(["Schedules.Invoke.translate", "Chat.StartRun"]);
});

test("S03 retrying an unconfirmed send reuses the ID without reclassifying", async ({ page }) => {
  const { input, actions } = await scheduleChat(page, true);
  await page.evaluate(() => localStorage.setItem("uncertain-send", "first"));
  await input.fill("line 1\nline 2");
  await input.press("Enter");
  await expect(page.getByText(/请求未确认，保留了输入/)).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(await actions()).toEqual(["Schedules.Invoke.translate", "Chat.StartRun", "Chat.StartRun"]);
});

test("S03/S05 editing cancels classification and invalidates a later preview", async ({ page }) => {
  const { input, card, actions } = await scheduleChat(page, true);
  await input.fill("等一刻钟喊我喝水");
  await expect(page.getByText("定时 · AI")).toHaveCount(0);
  expect(await actions()).toEqual([]);
  await page.evaluate(() => localStorage.setItem("hold-read", "Schedules.Invoke.translate"));
  await input.press("Enter");
  await expect(page.getByText(/正在用模型识别/)).toBeVisible();
  await input.press("Enter");
  await input.fill("过一会叫我喝水");
  await expect
    .poll(() => page.evaluate<string[]>(() => Reflect.get(window, "testCalls")))
    .toContain("aborted:Schedules.Invoke.translate");
  expect(await actions()).toEqual([]);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(card).toContainText("喝水");
  await input.fill("修改后的新文字");
  await expect(card).toHaveCount(0);
  expect(await actions()).toEqual(["Schedules.Invoke.translate"]);
});

for (const action of ["cancel", "switch"]) {
  test("S03 stop recognition on " + action + " without fallback or dispatch", async ({ page }) => {
    const { input, card, actions } = await scheduleChat(page, true);
    await page.evaluate(() => localStorage.setItem("hold-read", "Schedules.Invoke.translate"));
    await input.fill(scheduleText);
    await input.press("Enter");
    await expect(page.getByText(/正在用模型识别/)).toBeVisible();
    if (action === "cancel") {
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await expect(input).toHaveValue(scheduleText);
    } else {
      await page.getByRole("button", { name: "Beta", exact: true }).click();
      await expect(input).not.toHaveValue(scheduleText);
    }
    await expect
      .poll(() => page.evaluate<string[]>(() => Reflect.get(window, "testCalls")))
      .toContain("aborted:Schedules.Invoke.translate");
    await expect(card).toHaveCount(0);
    expect(await actions()).toEqual([]);
  });
}

test("S03 an ordinary Enter recognizes a compound interval before local rules", async ({
  page,
}) => {
  const { input, card, actions } = await scheduleChat(page, true);
  await input.fill("一个半小时后提醒我喝水");
  await input.press("Enter");
  await expect(card.getByRole("button", { name: "确认定时" })).toBeVisible();
  await expect(input).toHaveValue("一个半小时后提醒我喝水");
  expect(await actions()).toEqual(["Schedules.Invoke.translate"]);
  await card.getByRole("button", { name: "确认定时" }).click();
  await expect(input).toHaveValue("");
  expect(await actions()).toEqual(["Schedules.Invoke.translate", "Schedules.Invoke.create"]);
});

test("S03 a stale source does not fall through to sending or a second request", async ({
  page,
}) => {
  const { input, card, actions } = await scheduleChat(page, true);
  await page.evaluate(() => localStorage.setItem("stale-schedule-source", "1"));
  const draft = "等一刻钟叫我喝水";
  await input.fill(draft);
  await input.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(input).toHaveValue(draft);
  await expect(card).toHaveCount(0);
  expect(await actions()).toEqual(["Schedules.Invoke.translate"]);
});

test("S03 a manual schedule skips classification even with a model", async ({ page }) => {
  const { input, card, manual, actions } = await scheduleChat(page, true);
  await input.fill("喝水");
  await manual.click();
  await expect(card.getByLabel("提醒内容")).toHaveValue("喝水");
  await card.getByRole("button", { name: "取消" }).click();
  await expect(input).toHaveValue("喝水");
  expect(await actions()).toEqual([]);
});

test("S03 editing an unclear translation never retries or overwrites the original", async ({
  page,
}) => {
  const { input, card, manual, actions } = await scheduleChat(page, true);
  await page.evaluate(() => localStorage.setItem("schedule-unclear", "1"));
  const draft = "有空的时候提醒我休息";
  await input.fill(draft);
  await input.press("Enter");
  await expect(card.getByLabel("提醒内容")).toHaveValue(draft);
  await expect(card.getByRole("button", { name: /AI 识别/ })).toHaveCount(0);
  await card.getByLabel("提醒内容").fill("休息");
  await expect(manual).toHaveCount(0);
  await card.getByRole("button", { name: "取消" }).click();
  await expect(input).toHaveValue(draft);
  await expect(manual).toBeVisible();
  expect(await actions()).toEqual(["Schedules.Invoke.translate"]);
});

test("S05 expired review requires a new preview and never silently shifts its deadline", async ({
  page,
}) => {
  const { input, card, actions } = await scheduleChat(page);
  await page.evaluate(() => localStorage.setItem("expire-review", "1"));
  await input.fill(scheduleText);
  await input.press("Enter");
  await expect(card.getByRole("button", { name: "重新预览" })).toBeVisible();
  await expect(card.getByRole("button", { name: "确认定时" })).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem("expire-review"));
  await card.getByRole("button", { name: "重新预览" }).click();
  await expect(card.getByRole("button", { name: "确认定时" })).toBeVisible();
  expect(await actions()).toEqual(["Schedules.Query.resolve", "Schedules.Query.review"]);
});

test("S13 live requests require a model switch and fresh review before confirmation", async ({
  page,
}) => {
  const { input, card, actions } = await scheduleChat(page, true);
  const draft = "两分钟后告诉我200日元是多少人民币";
  await input.fill(draft);
  await input.press("Enter");
  await expect(card.getByRole("alert")).toContainText("切换到支持工具调用的模型");
  await expect(card.getByRole("button", { name: "确认定时" })).toHaveCount(0);
  await expect(card.getByLabel("每次必须联网搜索")).toBeChecked();
  await card.getByRole("button", { name: "设置联网" }).click();
  await page
    .getByRole("dialog", { name: "联网搜索" })
    .getByRole("button", { name: "切换模型" })
    .click();
  const settings = page.getByRole("dialog");
  await settings.getByLabel("模型名称").fill("search-model");
  await settings.getByRole("button", { name: "关闭设置" }).click();
  await expect(input).toHaveValue(draft);
  await expect(card.getByLabel("发给模型的指令")).toHaveValue("告诉我200日元是多少人民币");
  await expect(card.getByLabel("每次 Token 预算")).toHaveValue("");
  await card.getByRole("button", { name: "使用当前模型 search-model" }).click();
  await card.getByRole("button", { name: "预览定时任务" }).click();
  await expect(card).toContainText("每次必须联网搜索，查不到时停止");
  await expect(card).toContainText("跟随模型设置，无额外 Token 上限");
  await expect(card).toContainText("search-model");
  await expect(card.getByRole("button", { name: "确认定时" })).toBeVisible();
  expect(await actions()).toEqual(["Schedules.Invoke.translate", "Schedules.Query.review"]);
});

test("Scheduled lookups display a reviewed budget separately from prior usage", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("tools", "1");
    localStorage.setItem("budget-exceeded", "1");
  });
  const { input, card } = await scheduleChat(page, true);
  await input.fill("两分钟后告诉我200日元是多少人民币");
  await input.press("Enter");
  await expect(card).toContainText("跟随模型设置");
  await card.getByRole("button", { name: "编辑", exact: true }).click();
  await card.getByLabel("每次 Token 预算").fill("8000");
  await card.getByRole("button", { name: "预览定时任务" }).click();
  await expect(card).toContainText("每次预算 8000 Token");
  await card.getByRole("button", { name: "确认定时" }).click();
  await expect(input).toHaveValue("");
  await page.evaluate(() => window.dispatchEvent(new Event("fire-schedule")));
  const results = page.getByRole("region", { name: "对话定时任务" });
  await expect(results).toContainText("本次预算 8000 Token");
  await expect(results).toContainText("Token 4087 入 / 277 出");
  await expect(results).toContainText("留空跟随模型");
  await expect(results).not.toContainText("上下文");
});

test("S07/S13 review a bounded weekly model job in a narrow window", async ({ page }) => {
  const { input, card, actions } = await scheduleChat(page, true);
  await page.setViewportSize({ width: 480, height: 440 });
  await input.fill(scheduleText);
  await input.press("Enter");
  await card.getByRole("button", { name: "编辑", exact: true }).click();
  await card.getByLabel("执行方式").selectOption("agent.prompt");
  await card.getByLabel("发给模型的指令").fill("写一道练习题");
  await card.getByLabel("重复规则").selectOption("weekly");
  await card.getByRole("button", { name: "周四" }).click();
  await card.getByLabel("当地时间").fill("09:30");
  await card.getByLabel("结束条件").selectOption("until");
  await card.getByRole("button", { name: "预览定时任务" }).click();
  await expect(card).toContainText("请检查结束时间");
  await card.getByLabel("结束条件").selectOption("count");
  await card.getByLabel("计划执行次数").fill("3");
  const budget = card.getByLabel("每次 Token 预算");
  await expect(budget).toHaveValue("");
  await expect(budget).toHaveAttribute("placeholder", "留空跟随模型");
  for (const invalid of ["0", "-1", "1.5", "100000001"]) {
    await budget.fill(invalid);
    await card.getByRole("button", { name: "预览定时任务" }).click();
    await expect(card.getByRole("alert")).toContainText("留空跟随模型");
  }
  await budget.fill("3000");
  await card.getByRole("button", { name: "预览定时任务" }).click();
  await expect(card).toContainText("每周一、四 09:30");
  await expect(card).toContainText("剩余 3 次");
  await expect(card).toContainText("每次预算 3000 Token");
  await expect(card).toContainText("每次运行可能产生费用");
  await expect(card.getByText(/每次运行可能产生费用/)).toBeInViewport();
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(card.getByRole("button", { name: "确认定时" })).toBeInViewport();
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await card.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(budget).toHaveValue("3000");
  await budget.clear();
  await card.getByRole("button", { name: "预览定时任务" }).click();
  await expect(card).toContainText("跟随模型设置，无额外 Token 上限");
  await expect(card).not.toContainText("每次预算");
  expect(await actions()).toEqual([
    "Schedules.Invoke.translate",
    "Schedules.Query.review",
    "Schedules.Query.review",
  ]);
});

test("Web settings target the scheduled Bot and keep the manual draft", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("team", "1");
    localStorage.setItem("blocked-search", "1");
    localStorage.setItem("inbox-peer", "1");
    localStorage.setItem("com.kipivo.desktop.default-model.one", "demo:custom");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("fire-schedule")));
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: "检查联网设置" }).click();
  await expect(settings.getByRole("region", { name: "资料员 的自动联网权限" })).toBeVisible();
  await expect(settings.getByText("仅下一条消息")).toHaveCount(0);
  await settings.getByRole("button", { name: "返回定时任务" }).click();
  await settings.getByRole("button", { name: "新建定时任务" }).click();
  const card = page.getByRole("region", { name: "定时任务预览" });
  await card.getByLabel("执行方式").selectOption("agent.prompt");
  await card.getByLabel("任务名称").fill("查天气");
  await expect(card.getByLabel("每次 Token 预算")).toHaveValue("");
  await card.getByLabel("发给模型的指令").fill("查询北京天气");
  await card.getByLabel("每次必须联网搜索").check();
  await card.getByLabel("执行时间", { exact: true }).fill("2030-02-01T12:30:00");
  await card.getByRole("button", { name: "预览定时任务" }).click();
  await card.getByRole("button", { name: "设置联网" }).click();
  await expect(settings.getByRole("region", { name: "Test 的自动联网权限" })).toBeVisible();
  await settings.getByRole("button", { name: "检测并开启" }).click();
  await expect(settings).toContainText("已验证并开启工具调用");
  await settings.getByRole("button", { name: "返回定时任务" }).click();
  await expect(card.getByLabel("任务名称")).toHaveValue("查天气");
  await expect(card.getByLabel("发给模型的指令")).toHaveValue("查询北京天气");
  await expect(card.getByLabel("每次必须联网搜索")).toBeChecked();
  await expect(card.getByRole("button", { name: "确认定时" })).toHaveCount(0);
  await card.getByRole("button", { name: "预览定时任务" }).click();
  await expect(card.getByRole("button", { name: "确认定时" })).toBeVisible();
});

test("S02 settings use the same two-step editor without a provider or chat", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.getByRole("button", { name: "新建定时任务" }).click();
  const card = page.getByRole("region", { name: "定时任务预览" });
  await card.getByLabel("任务名称").fill("伸展一下");
  await card.getByLabel("提醒内容").fill("休息三分钟");
  await card.getByLabel("执行时间", { exact: true }).fill("2030-02-01T12:30:00");
  await card.getByRole("button", { name: "预览定时任务" }).click();
  await expect(card).toContainText("休息三分钟");
  await card.getByRole("button", { name: "确认定时" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByText("伸展一下", { exact: true })).toBeVisible();
});

test("E18 one overview and one inbox read for 50 schedules", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("many-schedules", "1"));
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await expect(page.getByRole("button", { name: /最近记录 ·/ })).toHaveCount(50);
  const reads = async () =>
    (await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls")))
      .filter(
        (name) =>
          (name.startsWith("Schedules.") && name !== "Schedules.TakeFocus") ||
          name.startsWith("Automations.Inbox") ||
          name === "Automations.Unread",
      )
      .sort();
  expect(await reads()).toEqual(["Automations.InboxPage", "Schedules.Query.overview"]);
  await expect(page.getByText("取消本次执行")).toHaveCount(0);
  await page.getByText("最近记录 · 执行中").click();
  await expect(page.getByText("取消本次执行")).toBeVisible();
  expect(await reads()).toEqual([
    "Automations.InboxPage",
    "Schedules.Query.overview",
    "Schedules.Query.overview",
  ]);
});

test("E18 a silent daemon completion refreshes both the schedule and the inbox", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await expect(page.getByText("最近记录 · 执行中")).toBeVisible();
  await expect(page.getByText("任务中心 · 0 未读")).toBeVisible();
  await expect(page.getByLabel("任务结束时发送系统通知")).not.toBeChecked();
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("schedule:changed", { detail: "once" }));
  });
  await expect
    .poll(async () => {
      const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
      return ["Schedules.Query.overview", "Automations.InboxPage"].map(
        (method) => calls.filter((m) => m === method).length,
      );
    })
    .toEqual([2, 2]);
  await expect(page.getByLabel("任务结束时发送系统通知")).not.toBeChecked();
});

test("E18 a delayed overview cannot undo notification settings", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await expect(page.getByText("最近记录 · 执行中")).toBeVisible();
  await page.evaluate(() => localStorage.setItem("hold-overview", "1"));
  await page.getByText("最近记录 · 执行中").click();
  await page.waitForFunction(() => typeof Reflect.get(window, "releaseOverview") === "function");
  const toggle = page.getByLabel("任务结束时发送系统通知");
  await toggle.check();
  await page.evaluate(() => Reflect.get(window, "releaseOverview")());
  await expect(page.getByText("取消本次执行")).toBeVisible();
  await expect(toggle).toBeChecked();
  const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(calls.filter((name) => name === "Schedules.Query.overview")).toHaveLength(3);
});

test("E18 cancel the running occurrence without pausing its schedule", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.getByText("最近记录 · 执行中").click();
  await page.getByText("取消本次执行").click();
  await expect(page.getByText("最近记录 · 已取消")).toBeVisible();
  await expect(page.getByText("暂停", { exact: true })).toBeEnabled();
});

test("E20 show pending changes, resolve a conflict and explicitly apply the theme", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("账号设置").click();
  await page.getByLabel("选择要同步的外观主题").selectOption("dark");
  await page.getByRole("button", { name: "同步", exact: true }).click();
  await expect(page.getByText("待同步", { exact: true })).toBeVisible();
  await page.getByText("重试同步").click();
  await expect(page.getByText("云端 · 浅色 · v2")).toBeVisible();
  await page.getByText("使用本机更改").click();
  await expect(page.getByText("已同步 · v3")).toBeVisible();
  await page.getByText("应用云端主题").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("E08/E10 draft persists across reload and the narrow drawer returns focus", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByLabel("消息输入框").fill("keep locally");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("draft:Alpha")))
    .toBe("keep locally");
  await page.reload();
  await page.setViewportSize({ width: 480, height: 440 });
  const drawer = page.getByRole("button", { name: "打开会话列表" });
  await drawer.click();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeFocused();
  await drawer.click();
  await page.getByRole("dialog").getByText("Alpha", { exact: true }).click();
  await expect(page.getByLabel("消息输入框")).toHaveValue("keep locally");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeInViewport();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(480);
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/narrow.png" });
});

test("E11 a background approval stays on its thread without resubmission", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByLabel("消息输入框").fill("line 1\nline 2");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByLabel("工具调用记录")).toBeVisible();
  await page.getByText("Beta", { exact: true }).click();
  await expect(page.getByLabel("工具调用记录")).toHaveCount(0);
  await expect(page.getByRole("navigation").getByText("待批准")).toBeVisible();
  await page.getByText("Alpha", { exact: true }).click();
  await expect(page.getByLabel("工具调用记录")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual(["send"]);
});

test("E08 returning from the list restores the reading position", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("answer", "A long answer.\n\n".repeat(140)));
  await page.goto("/");
  const open = () => page.getByText("Alpha", { exact: true }).click();
  await open();
  const history = page.getByRole("region", { name: "消息历史" });
  await expect(history.getByRole("paragraph")).toHaveCount(140);
  await history.evaluate((el) => {
    el.scrollTop = 143;
  });
  await expect(page.getByText("跳至最新")).toBeVisible();
  await page.getByText("返回列表").click();
  await open();
  await expect.poll(() => history.evaluate((el) => el.scrollTop)).toBe(143);
});

test("Abandoning a panel or changing inputs cancels only the outstanding read", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const hold = async (
    method: string,
    start: () => Promise<unknown>,
    cancel: () => Promise<unknown>,
  ) => {
    await page.evaluate((key) => localStorage.setItem("hold-read", key), method);
    const calls = () => page.evaluate<string[]>(() => Reflect.get(window, "testCalls"));
    await start();
    await expect.poll(calls).toContain("started:" + method);
    await cancel();
    await expect.poll(calls).toContain("aborted:" + method);
  };
  await page.keyboard.press("Control+k");
  const search = page.getByLabel("全局搜索消息");
  await hold(
    "Chat.Query.messages.search",
    () => search.fill("first"),
    () => search.fill("second"),
  );
  await expect(page.getByText("Matched second in Alpha")).toBeVisible();
  await page.getByRole("button", { name: "关闭搜索" }).click();
  await hold(
    "Chat.Query.context.preview",
    () => page.getByRole("button", { name: "上下文", exact: true }).click(),
    () => page.getByLabel("消息输入框").fill("next"),
  );
  await page.getByRole("button", { name: "上下文", exact: true }).click();
  await expect(page.getByText("Synthetic context")).toBeVisible();
  await page.getByRole("button", { name: "收起上下文" }).click();
  await page.getByRole("button", { name: "模型", exact: true }).click();
  const providers = page.getByLabel("选择模型服务");
  await providers.selectOption("demo");
  await hold(
    "Providers.ListModels",
    () => page.getByText("测试连接并获取模型").click(),
    () => providers.selectOption("fixture"),
  );
  await providers.selectOption("demo");
  await page.getByLabel("模型名称").fill("custom");
  await page.getByText(/模型能力 ·/).click();
  await hold(
    "Providers.InspectModel",
    () => page.getByText("从服务读取").click(),
    () => page.keyboard.press("Escape"),
  );
  await hold(
    "Tasks.Query.workspace",
    () => page.getByRole("button", { name: "任务中心" }).click(),
    () => page.keyboard.press("Escape"),
  );
});

test("E09 discover a model and preview local context without starting a run", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByRole("button", { name: "模型", exact: true }).click();
  await page.getByLabel("选择模型服务").selectOption("demo");
  await page.getByText("测试连接并获取模型").click();
  await page.getByLabel("服务模型列表").selectOption("other");
  await page.getByText("设为应用默认").click();
  const feedback = page.getByLabel("操作提示");
  await expect(feedback).toContainText("已保存应用默认模型");
  await feedback.getByRole("button", { name: "关闭提示" }).click({ timeout: 2500 });
  await expect(feedback.locator("[data-sonner-toast]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "关闭设置" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "上下文", exact: true }).click();
  await expect(page.getByText("Synthetic context")).toBeVisible();
  await expect(page.getByText(/预计摘要\s*18\s*条/)).toBeVisible();
  await expect(page.getByText(/发送时会额外调用一次当前模型/)).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([]);
});

test("E12 a question keeps its text selectable, copyable and editable", async ({ page }) => {
  await installBridge(page);
  const question = "第一行  ABC\n第二行 " + "x".repeat(120);
  await page.addInitScript((text) => {
    localStorage.setItem("question", text);
    localStorage.setItem("answer", "收到");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => localStorage.setItem("copied", value) },
    });
  }, question);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  const bubble = page.getByLabel("消息历史").getByRole("listitem").filter({ hasText: "第一行" });
  const body = bubble.getByRole("paragraph");
  await bubble.selectText();
  expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe(question);
  expect(await bubble.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await bubble.getByRole("button", { name: "复制消息" }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("copied"))).toBe(question);
  await bubble.getByRole("button", { name: "编辑重发" }).click();
  const editor = page.getByLabel("编辑问题并重发");
  await expect(editor).toHaveValue(question);
  await editor.fill("临时修改");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(body).toHaveText(question);
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([]);
});

test("E12 offline Markdown renders code without loading remote media", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() =>
    localStorage.setItem(
      "answer",
      "## 分析结果\n\n可以使用以下示例。\n\n\u0060\u0060\u0060ts\nconst value = 42;\n\u0060\u0060\u0060\n\n![远程图片](https://example.invalid/image.png)\n\n[invalid](javascript:alert(1))",
    ),
  );
  let external = 0;
  await page.route("https://example.invalid/**", (route) => {
    external++;
    return route.abort();
  });
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "分析结果" })).toBeVisible();
  await expect(page.locator("pre .hljs-keyword")).toHaveText("const");
  await expect(page.getByRole("link", { name: "invalid" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "复制", exact: true })).toBeVisible();
  expect(external).toBe(0);
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/answer.png" });
});

test("E17 retry pending cleanup without deleting again", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("pending", "1"));
  await page.goto("/");
  await expect(page.getByText(/份附件副本待清理/)).toBeVisible();
  await page.getByText("重试清理").click();
  await expect(page.getByText("重试清理")).toHaveCount(0);
});

test("E19 the prerendered login directory stays behind the session gate", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("signed-out", "1"));
  await page.goto("/login/");
  await expect(page.getByLabel("邮箱")).toBeVisible();
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
});

test("E19 remote revocation and local recovery survive reload", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("fail-out", "1"));
  await page.goto("/login");
  await page.getByText("查看登录会话").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("远程退出").click();
  await expect(page.getByText("远程退出")).toHaveCount(0);
  await page.getByText("退出登录").click();
  await expect(page.getByText(/服务器会话未确认注销/)).toBeVisible();
  await page.reload();
  await page.getByText("重试清除本机凭据").click();
  await expect(page.getByText("重试清除本机凭据")).toHaveCount(0);
  await expect(page.getByLabel("云端偏好同步")).toHaveCount(0);
});

test("E10 a conflicting send keeps its draft even if the request ID has a receipt", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("conflicting-receipt", "yes"));
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  const box = page.getByLabel("消息输入框");
  await box.fill("line 1\nline 2");
  await box.press("Enter");
  await expect(page.getByText("请求内容与已有记录冲突，请核对对话后重试。").first()).toBeVisible();
  const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(calls.filter((m) => m === "Chat.StartRun")).toHaveLength(1);
  expect(calls).not.toContain("Chat.Query.run.receipt");
  await expect(box).toHaveValue("line 1\nline 2");
  expect(await page.evaluate(() => localStorage.getItem("draft:Alpha"))).toBe("line 1\nline 2");
});

for (const reopenEarly of [false, true]) {
  test(
    "E10 switch threads and reopen " + (reopenEarly ? "before" : "after") + " a delayed receipt",
    async ({ page }) => {
      await installBridge(page);
      await page.addInitScript(() => {
        localStorage.setItem("hold-send", "1");
        localStorage.setItem("drop", "1");
      });
      await page.goto("/");
      const alpha = page.getByRole("button", { name: "Alpha", exact: true });
      const beta = page.getByRole("button", { name: "Beta", exact: true });
      const back = page.getByRole("button", { name: "返回列表" });
      const box = page.getByLabel("消息输入框");
      const stop = page.getByRole("button", { name: "停止" });
      await alpha.click();
      await box.fill("line 1\nline 2");
      await box.press("Enter");
      await page.waitForFunction(() => typeof Reflect.get(window, "releaseSend") === "function");
      await expect(back).toBeEnabled();
      if (reopenEarly) await back.click();
      await beta.click();
      await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
      await box.fill("new draft in Beta");
      if (reopenEarly) await alpha.click();
      await page.evaluate(() => Reflect.get(window, "releaseSend")());
      const calls = () => page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
      await expect.poll(calls).toContain("Chat.Query.run.receipt");
      if (!reopenEarly) {
        await expect(box).toHaveValue("new draft in Beta");
        await expect(stop).toHaveCount(0);
        await alpha.click();
      }
      await expect(stop).toBeVisible();
      await expect(box).toHaveValue("");
      await beta.click();
      await expect(box).toHaveValue("new draft in Beta");
      const recorded = await calls();
      expect(recorded.filter((m) => m === "Chat.StartRun")).toHaveLength(1);
      expect(recorded.filter((m) => m === "Chat.Query.run.receipt")).toHaveLength(1);
    },
  );
}

test("E10/E13 lost acknowledgment resolves once with the selected web scope", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("drop", "1");
    localStorage.setItem("tools", "1");
  });
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  const box = page.getByLabel("消息输入框");
  await box.fill("line 1\nline 2");
  await page.getByRole("button", { name: "联网设置" }).click();
  await page.getByRole("button", { name: /本轮允许联网/ }).click();
  await page.getByRole("button", { name: "关闭设置" }).click();
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(page.getByRole("button", { name: "联网设置" })).toHaveText(/联网前询问/);
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual(["web"]);
});

test("E12 group unanswered attempts, inspect model settings, and retire the notice on recovery", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("limited-attempts", "1");
    localStorage.setItem("com.kipivo.desktop.default-model.one", "demo:custom");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const history = page.getByLabel("消息历史");
  const retry = history.getByRole("button", { name: "重试", exact: true });
  await expect(retry).toHaveCount(1);
  await expect(history).toContainText("已达 4096 Token 输出上限");
  await expect(history).toContainText("已尝试 3 次 · 上次 Token 662 入 / 4096 出");
  await expect(history).not.toContainText("PROVIDER_UNAVAILABLE");
  await expect(history.getByLabel("工具调用记录")).toContainText("历史搜索");
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/limited.png" });
  await page.setViewportSize({ width: 480, height: 440 });
  await retry.scrollIntoViewIfNeeded();
  await expect(retry).toBeInViewport();
  expect(await history.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (process.env.KIPIVO_CAPTURE)
    await page.screenshot({ path: "test-results/limited-narrow.png" });
  await page.setViewportSize({ width: 980, height: 750 });
  await history.getByRole("button", { name: "模型设置" }).click();
  // The failed turn keeps the historical cap even after switching to automatic.
  await expect(page.getByLabel("最大输出", { exact: true })).toHaveValue("");
  if (process.env.KIPIVO_CAPTURE)
    await page.screenshot({ path: "test-results/limit-settings.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "联网设置" }).click();
  await expect(page.getByRole("dialog", { name: "联网搜索" })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([]);
  await retry.click();
  await expect(page.getByText(/重试会再次调用模型/)).toBeVisible();
  await page.getByText("生成新版本").click();
  await expect(history).toContainText("整理完成");
  await expect(history).not.toContainText("输出上限");
  await expect(retry).toHaveCount(0);
  await expect(history.getByLabel("工具调用记录")).toContainText("历史搜索");
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([
    "retry:demo:custom",
  ]);
});

test("E12 dismissing a retry sends nothing and confirming uses only the chosen model", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("answer", "synthetic"));
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  const retry = page.getByRole("button", { name: "重试生成" });
  await retry.click();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([]);
  await retry.click();
  await page.getByLabel("重试服务").selectOption("demo");
  await page.getByLabel("重试模型").fill("custom");
  await page.getByText("生成新版本").click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "testCalls")))
    .toEqual(["retry:demo:custom"]);
  await expect(page.getByRole("button", { name: "fixture-text" })).toBeVisible();
});

test("E09 first launch configures a model without sending a prompt and keeps defaults per account", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    if (!localStorage.getItem("connected")) localStorage.setItem("fresh", "1");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "配置模型服务" }).click();
  await page.getByRole("button", { name: "自定义" }).click();
  for (const label of ["模型服务名称", "模型服务端点", "API 密钥"]) {
    const field = page.getByLabel(label);
    await expect(field).toHaveAttribute("spellcheck", "false");
    await expect(field).toHaveAttribute("autocorrect", "off");
    await expect(field).toHaveAttribute("autocapitalize", "off");
  }
  await page.getByLabel("模型服务名称").fill("Test");
  await page.getByLabel("模型服务端点").fill("https://provider.example.invalid/v1");
  await page.getByLabel("API 密钥").fill(crypto.randomUUID());
  await page.getByText("保存并继续").click();
  const feedback = page.getByLabel("操作提示");
  await expect(feedback).toContainText("模型服务已保存");
  await page.getByText("测试连接并获取模型").click();
  await page.getByLabel("服务模型列表").selectOption("other");
  await page.getByText("设为默认并开始对话").click();
  await expect(feedback).toContainText("已保存应用默认模型");
  await expect(feedback.locator("[data-sonner-toast]")).toHaveCount(1);
  await expect(page.getByLabel("消息输入框")).toBeEnabled();
  await expect(page.getByRole("button", { name: "other", exact: true })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([]);
  const reads = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(reads.filter((name) => name === "Chat.Invoke.conversation.create")).toHaveLength(1);
  expect(reads.filter((name) => name === "Chat.Query.conversation.list")).toHaveLength(1);
  expect(reads).not.toContain("Chat.Query.conversation.get");
  await page.reload();
  await expect(page.getByText("Test · other")).toBeVisible();
  await page.evaluate(() => localStorage.setItem("owner", "two"));
  await page.reload();
  await expect(page.getByText("Test · fixture-text")).toBeVisible();
});

test("E19 email verification and password recovery keep the native workspace locked", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("mail", "1");
    localStorage.setItem("signed-out", "1");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("昵称").fill("Test");
  await page.getByLabel("邮箱").fill("test@example.invalid");
  await page.getByLabel("密码").fill(crypto.randomUUID());
  await page.getByRole("button", { name: "创建账号" }).click();
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "确认验证邮箱" }).click();
  await expect(page.getByText("邮箱已验证，请登录。")).toBeVisible();
  await page.getByText("忘记密码？").click();
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByLabel("验证码", { exact: true }).fill("000000");
  await page.getByLabel("新密码").fill(crypto.randomUUID());
  await page.getByRole("button", { name: "确认重置密码" }).click();
  await expect(page.getByRole("alert")).toContainText("验证码无效");
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "确认重置密码" }).click();
  await expect(page.getByText("密码已更新，请使用新密码登录。")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([
    "verify",
    "request-reset",
    "reset",
  ]);
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
});

test("E19 browser verification uses the same-origin OTP endpoints and requires a fresh login", async ({
  page,
}) => {
  const paths: string[] = [];
  await page.route("**/api/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/auth/", "");
    if (path === "capabilities") return route.fulfill({ json: { emailCodes: true } });
    if (path === "get-session") return route.fulfill({ json: null });
    paths.push(path);
    if (path === "email-otp/verify-email")
      return route.fulfill({ json: { status: true, token: null } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "验证邮箱", exact: true }).click();
  await page.getByLabel("邮箱", { exact: true }).fill("sample@example.invalid");
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "确认验证邮箱" }).click();
  await expect(page.getByText("邮箱已验证，请登录。")).toBeVisible();
  await page.getByText("忘记密码？").click();
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await page.getByLabel("新密码").fill(crypto.randomUUID());
  await page.getByRole("button", { name: "确认重置密码" }).click();
  await expect(page.getByText("密码已更新，请使用新密码登录。")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect(paths).toEqual([
    "email-otp/send-verification-otp",
    "email-otp/verify-email",
    "email-otp/request-password-reset",
    "email-otp/reset-password",
  ]);
});

test("E19 toast distinguishes saved accounts from failed local sessions without exposing credentials", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("signed-out", "1");
    localStorage.setItem("deny-credential", "1");
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("昵称").fill("Test");
  const email = "test@example.invalid";
  await page.getByLabel("邮箱").fill(email);
  const password = crypto.randomUUID();
  await page.getByLabel("密码").fill(password);
  const submit = page.locator('button[type="submit"]');
  await submit.click();
  const feedback = page.getByLabel("操作提示");
  await expect(feedback).toContainText("账号已创建，尚未登录");
  await expect(feedback).not.toContainText(email);
  await expect(feedback).not.toContainText(password);
  await expect(page.getByLabel("昵称")).toHaveCount(0);
  await expect(page.getByLabel("邮箱")).toHaveValue(email);
  await expect(page.getByLabel("密码")).toHaveValue("");
  await expect(page.getByRole("alert")).toContainText("钥匙串");
  await expect(page.locator("[data-sonner-toast]")).toHaveCSS("opacity", "1");
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/toast.png" });
  await page.getByRole("button", { name: "关闭提示" }).click();
  await expect(feedback.getByText("账号已创建，尚未登录")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("钥匙串");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("deny-credential"));
  await page.getByLabel("密码").fill(password);
  await submit.click();
  await expect(page).toHaveURL("/");
  await expect(feedback).toContainText("已登录");
});

test("E19 repeated registration returns to login and keeps the address", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("signed-out", "1");
    localStorage.setItem("duplicate", "1");
  });
  await page.setViewportSize({ width: 480, height: 440 });
  await page.goto("/login");
  await page.getByRole("radio", { name: "深色" }).check({ force: true });
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("昵称").fill("Test");
  await page.getByLabel("邮箱").fill("test@example.invalid");
  await page.getByLabel("密码").fill(crypto.randomUUID());
  await page.locator('button[type="submit"]').click();
  await expect(page.getByLabel("操作提示")).toContainText("该邮箱已注册");
  await expect(page.getByLabel("邮箱")).toHaveValue("test@example.invalid");
  await expect(page.getByLabel("昵称")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "关闭提示" })).toBeInViewport();
  await expect(page.locator("[data-sonner-toast]")).toHaveCSS("opacity", "1");
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/toast-dark.png" });
  await expect(page.getByText("该邮箱已注册")).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByRole("alert")).toContainText("使用已有账号");
});

test("E19 native OAuth can cancel, retry, link and confirm unlink", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("social", "1");
    localStorage.setItem("signed-out", "1");
    localStorage.setItem("hold-oauth", "1");
  });
  await page.setViewportSize({ width: 1000, height: 680 });
  await page.goto("/login");
  await expect(page).toHaveTitle("Kipivo");
  await expect(page.getByRole("heading", { name: "Kipivo", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "使用 GitHub 登录" })).toBeVisible();
  await expect(page.locator('button[type="submit"]')).toBeInViewport();
  await page.getByRole("button", { name: "使用 Google 登录" }).click();
  await expect(page.getByLabel("密码")).toBeDisabled();
  await page.getByRole("button", { name: "取消授权" }).click();
  await expect(page.getByRole("alert")).toContainText("已取消授权");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("hold-oauth"));
  await page.getByRole("button", { name: "使用 GitHub 登录" }).click();
  await expect(page.getByLabel("本地对话")).toBeVisible();
  await page.getByText("账号设置").click();
  await page.getByRole("button", { name: "绑定 Google", exact: true }).click();
  const unlink = page.getByRole("button", { name: "解绑 Google" });
  page.once("dialog", (d) => d.dismiss());
  await unlink.click();
  await expect(unlink).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await unlink.click();
  await expect(page.getByRole("button", { name: "绑定 Google", exact: true })).toBeVisible();
});

for (const outcome of ["removed", "missing", "last"] as const) {
  test(`E19 web unlink (${outcome}) discards stale controls and retries only the list`, async ({
    page,
  }) => {
    const user = { id: "one", name: "Test", email: "one@example.invalid" };
    const google = { id: "link-id", provider: "google" };
    let writes = 0;
    let retry = false;
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/get-session"))
        return route.fulfill({ json: { user, session: { userId: user.id } } });
      if (path.endsWith("/capabilities"))
        return route.fulfill({ json: { providers: ["google"], emailCodes: false } });
      if (path.endsWith("/methods/unlink")) {
        expect(route.request().postDataJSON()).toEqual({ id: google.id });
        writes++;
        return outcome === "removed"
          ? route.fulfill({ json: { removed: true } })
          : route.fulfill({ status: 409, json: { error: outcome } });
      }
      if (path.endsWith("/methods")) {
        if (writes && !retry) return route.fulfill({ status: 503, json: {} });
        const last = retry && outcome === "last";
        return route.fulfill({
          json: { password: !last, accounts: !retry || last ? [google] : [] },
        });
      }
      return route.fulfill({ json: { synced: false, theme: "system", revision: 0 } });
    });
    await page.goto("/login");
    const panel = page.getByRole("region", { name: "登录方式" });
    const unlink = panel.getByRole("button", { name: "解绑 Google" });
    page.once("dialog", (dialog) => dialog.accept());
    await unlink.click();
    const messages = {
      removed: "暂时无法获取登录方式",
      missing: "登录方式已变更",
      last: "保留至少一种",
    };
    await expect(panel.getByRole("alert")).toContainText(messages[outcome]);
    if (outcome === "removed")
      await expect(page.getByText("已解除绑定", { exact: true })).toBeVisible();
    await expect(unlink).toHaveCount(0);
    retry = true;
    await panel.getByRole("button", { name: "刷新登录方式" }).click();
    if (outcome === "last") await expect(panel.getByText("唯一登录方式")).toBeVisible();
    else
      await expect(panel.getByRole("button", { name: "绑定 Google", exact: true })).toBeVisible();
    expect(writes).toBe(1);
  });
}

test("E19 web only offers configured providers and preserves the recovery path", async ({
  page,
}) => {
  await page.route("**/api/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/capabilities"))
      return route.fulfill({ json: { providers: ["github"], emailCodes: false } });
    if (path.endsWith("/sign-in/social")) {
      const input = route.request().postDataJSON();
      expect(input.provider).toBe("github");
      expect(input.callbackURL).toBe("http://127.0.0.1:5173/");
      return route.fulfill({
        json: { url: input.errorCallbackURL + "&error=account_not_linked", redirect: true },
      });
    }
    return route.fulfill({ json: null });
  });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "使用 GitHub 登录" })).toBeVisible();
  await expect(page.getByRole("button", { name: "使用 Google 登录" })).toHaveCount(0);
  await page.getByRole("button", { name: "使用 GitHub 登录" }).click();
  await expect(page.getByRole("alert")).toContainText("原方式登录");
  await expect(page.getByLabel("邮箱")).toBeEnabled();
});

test("E19 login capabilities can recover independently without clearing the form", async ({
  page,
}) => {
  let available = false;
  await page.route("**/api/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/capabilities"))
      return available
        ? route.fulfill({ json: { providers: ["github"], emailCodes: true } })
        : route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: null });
  });
  await page.goto("/login");
  const retry = page.getByRole("button", { name: "登录方式加载失败，点击重试" });
  await expect(retry).toBeVisible();
  await page.getByLabel("邮箱").fill("test@example.invalid");
  available = true;
  await retry.click();
  await expect(page.getByRole("button", { name: "使用 GitHub 登录" })).toBeVisible();
  await expect(page.getByRole("button", { name: "忘记密码？" })).toBeVisible();
  await expect(page.getByLabel("邮箱", { exact: true })).toHaveValue("test@example.invalid");
  await expect(retry).toHaveCount(0);
});

test("E19 retrying session verification also restores the available login methods", async ({
  page,
}) => {
  let offline = true;
  await page.route("**/api/auth/**", async (route) => {
    if (offline) return route.fulfill({ status: 503, json: {} });
    if (new URL(route.request().url()).pathname.endsWith("/capabilities"))
      return route.fulfill({ json: { providers: ["google"], emailCodes: true } });
    return route.fulfill({ json: null });
  });
  await page.goto("/login");
  await expect(page.getByText("登录方式加载失败，点击重试")).toBeVisible();
  offline = false;
  await page.getByRole("button", { name: "重新检查登录状态" }).click();
  await expect(page.getByRole("button", { name: "使用 Google 登录" })).toBeVisible();
  await expect(page.getByRole("button", { name: "忘记密码？" })).toBeVisible();
});

test("E19 stale web sessions get a reauthentication prompt when linking", async ({ page }) => {
  const user = { id: "one", name: "Test", email: "one@example.invalid" };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/get-session"))
      return route.fulfill({ json: { user, session: { userId: user.id } } });
    if (path.endsWith("/capabilities"))
      return route.fulfill({ json: { providers: ["github"], emailCodes: false } });
    if (path.endsWith("/methods")) return route.fulfill({ json: { password: true, accounts: [] } });
    if (path.endsWith("/link-social"))
      return route.fulfill({ status: 403, json: { code: "SESSION_NOT_FRESH" } });
    return route.fulfill({ json: { synced: false, theme: "system", revision: 0 } });
  });
  await page.goto("/login");
  const panel = page.getByRole("region", { name: "登录方式" });
  await panel.getByRole("button", { name: "绑定 GitHub" }).click();
  await expect(panel.getByRole("alert")).toContainText("请重新登录");
});

test("E20 global Cmd+K search palette, scope toggle, and workspace shortcuts", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Alpha", exact: true })).toBeVisible();

  // Cmd/Ctrl+K opens global search palette with recent conversations.
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "全局搜索" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Alpha/ })).toBeVisible();

  // Typing queries all Bots by default, and toggling scope passes the current botId.
  const searchInput = dialog.getByLabel("全局搜索消息");
  await searchInput.fill("sqlite");
  await expect(dialog.getByText("Matched sqlite in Alpha")).toBeVisible();
  await dialog.getByRole("button", { name: "当前 Bot" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { testCalls: string[] }).testCalls))
    .toEqual(expect.arrayContaining(["search::sqlite", "search:bot:sqlite"]));
  await expect(dialog.getByText("Matched sqlite in Beta")).toBeVisible();

  // ArrowDown + Enter opens Beta and closes the dialog.
  await searchInput.press("ArrowDown");
  await searchInput.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();

  // Ctrl+, opens model settings; Escape closes it.
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "模型设置" });
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // Ctrl+N creates/opens a new conversation (mock returns Alpha) and records both search scopes.
  await page.keyboard.press("Control+n");
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { testCalls: string[] }).testCalls))
    .toEqual(expect.arrayContaining(["search::sqlite", "search:bot:sqlite"]));
});

test("E21 conversation Markdown export downloads formatted markdown", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("answer", "Exported reply body"));
  await page.goto("/");

  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await expect(page.getByText("Exported reply body")).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出为 Markdown" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("Alpha.md");
  await expect(page.getByRole("button", { name: "导出为 Markdown" })).toContainText("已导出");

  const stream = await download.createReadStream();
  expect(stream).not.toBeNull();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const content = Buffer.concat(chunks).toString("utf8");
  expect(content).toContain("# Alpha");
  expect(content).toContain("Exported reply body");
});

test("E22 conversation inline rename, pinning order, and bulk cleanup", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");

  const sidebar = page.locator("aside nav");
  await expect(sidebar.getByRole("button", { name: "Alpha", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Beta", exact: true })).toBeVisible();

  // Inline rename Alpha -> Renamed Alpha.
  const alphaRow = sidebar.locator("li").filter({ hasText: "Alpha" });
  await alphaRow.getByRole("button", { name: "重命名对话" }).click();
  const renameInput = sidebar.getByLabel("重命名对话标题");
  await renameInput.fill("Renamed Alpha");
  await renameInput.press("Enter");
  await expect(sidebar.getByRole("button", { name: "Renamed Alpha", exact: true })).toBeVisible();

  // Pin Beta so it floats to the top ahead of Renamed Alpha.
  const betaRow = sidebar.locator("li").filter({ hasText: "Beta" });
  await betaRow.getByRole("button", { name: "置顶对话" }).click();
  await expect(sidebar.locator("ul li").first()).toContainText("Beta");

  // Bulk manage: select unpinned only (Renamed Alpha) and delete it while keeping pinned Beta.
  await sidebar.getByRole("button", { name: "批量管理对话" }).click();
  await sidebar.getByRole("button", { name: "选未置顶" }).click();
  const deleteBtn = sidebar.getByRole("button", { name: "删除 (1)" });
  await expect(deleteBtn).toBeEnabled();

  page.once("dialog", (confirm) => void confirm.accept());
  await deleteBtn.click();

  await expect(sidebar.getByText("已清理 1 条对话。")).toBeVisible();
  await expect(sidebar.getByText("Renamed Alpha")).toHaveCount(0);
  await expect(sidebar.getByText("Beta")).toBeVisible();
});

test("E09 a listed key can become locked before discovery and recover on retry", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  await page.getByLabel("选择模型服务").selectOption("demo");
  await page.getByLabel("模型名称").fill("custom");
  await page.evaluate(() => localStorage.setItem("key-locked", "1"));
  const discover = page.getByText("测试连接并获取模型");
  await discover.click();
  const locked = page.getByText("系统钥匙串已锁定，请解锁后重试。");
  await expect(locked).toBeVisible();
  await page.getByText(/模型能力 ·/).click();
  await page.getByText("从服务读取").click();
  await expect(locked).toHaveCount(2);
  await expect(page.getByText(/认证失败/)).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem("key-locked"));
  await discover.click();
  await expect(page.getByLabel("服务模型列表")).toBeVisible();
  await page.getByText("从服务读取").click();
  await expect(page.getByLabel("上下文窗口")).toHaveValue("65536");
  await expect(locked).toHaveCount(0);
});

test("E09 an unavailable key can be checked again without replacing it", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("key-unavailable", "1"));
  await page.goto("/");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  const retry = page.getByRole("button", { name: "重新检查密钥" });
  await expect(retry).toBeVisible();
  await expect(page.getByLabel("Demo 的新密钥")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "移除", exact: true })).toBeDisabled();
  await page.evaluate(() => localStorage.removeItem("key-unavailable"));
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.getByLabel("Demo 的新密钥")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "移除", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).not.toContain(
    "Providers.SaveProvider",
  );
});

test("E09 replacing a missing provider key keeps its configuration", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("key-missing", "1"));
  await page.goto("/");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  const input = page.getByLabel("Demo 的新密钥");
  await input.fill("fixture");
  await page.getByRole("button", { name: "更新密钥" }).click();
  await expect(input).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("key-missing"))).toBeNull();
});

test("login preference follows the tray and refreshes on focus", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("账号设置", { exact: true }).click();
  await page.getByRole("button", { name: "偏好设置" }).click();
  const control = page.getByRole("switch", { name: "登录时自动启动" });
  await expect(control).toBeEnabled();
  await expect(control).not.toBeChecked();
  await page.evaluate(() => {
    localStorage.setItem("fixture-login", "on");
    window.dispatchEvent(new CustomEvent("desktop:open-at-login", { detail: true }));
  });
  await expect(control).toBeChecked();
  await page.evaluate(() => {
    localStorage.setItem("fixture-login", "off");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(control).not.toBeChecked();
  await control.click();
  await expect(control).toBeChecked();
});

async function catalogCalls(page: Page) {
  return (await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"))).filter(
    (method) => method.startsWith("Automations."),
  );
}

test("MCP catalog commands return the updated list and retry only a failed read", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.getByRole("button", { name: "MCP 服务", exact: true }).click();
  await page.getByLabel("服务名称").fill("Demo");
  await page.getByLabel("MCP 地址").fill("http://127.0.0.1:8000/mcp");
  const before = (await catalogCalls(page)).length;
  await page.getByRole("button", { name: "发现工具", exact: true }).click();
  const toggle = page.getByRole("checkbox", { name: "启用 Demo" });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();
  expect((await catalogCalls(page)).slice(before)).toEqual([
    "Automations.Invoke",
    "Automations.Invoke",
  ]);
  await page.evaluate(() => localStorage.setItem("fail-catalog-refresh", "once"));
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeEnabled();
  expect((await catalogCalls(page)).slice(before + 2)).toEqual([
    "Automations.Invoke",
    "Automations.ListServers",
  ]);
  await page.evaluate(() => localStorage.setItem("fail-catalog-refresh", "twice"));
  await toggle.click();
  await expect(toggle).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("修改已保存");
  expect((await catalogCalls(page)).slice(before + 4)).toEqual([
    "Automations.Invoke",
    "Automations.ListServers",
  ]);
  await page.evaluate(() => localStorage.removeItem("fail-catalog-refresh"));
  await page.getByRole("button", { name: "技能", exact: true }).click();
  await page.getByRole("button", { name: "MCP 服务", exact: true }).click();
  await expect(toggle).toBeChecked();
  await page.getByRole("button", { name: "移除", exact: true }).click();
  await expect(toggle).toHaveCount(0);
  expect((await catalogCalls(page)).at(-1)).toBe("Automations.Invoke");
});

test("Pi skills require review and Bot enablement before slash selection", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.getByRole("button", { name: "技能", exact: true }).click();
  await page.getByText("试用周报示例").click();
  await expect(page.getByText("SKILL.md", { exact: true })).toBeVisible();
  const before = (await catalogCalls(page)).length;
  await page.getByText("确认安装").click();
  const toggle = page.getByRole("checkbox", { name: "启用 /weekly-review", exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();
  const automatic = page.getByRole("checkbox", { name: "自动匹配", exact: true });
  await automatic.check();
  await expect(automatic).toBeChecked();
  expect((await catalogCalls(page)).slice(before)).toEqual([
    "Automations.Invoke",
    "Automations.Invoke",
    "Automations.Invoke",
  ]);
  await page.getByRole("button", { name: "关闭设置" }).click();
  const box = page.getByLabel("消息输入框");
  await box.fill("/week");
  await page.getByRole("button", { name: /weekly-review/ }).click();
  await expect(box).toHaveValue("/skill:weekly-review ");
  await expect(page.getByText("已选择 /weekly-review")).toBeVisible();
});

test("Run now updates the task inbox and marks a result read", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.getByText("立即运行").click();
  await expect(page.getByText("任务中心 · 1 未读")).toBeVisible();
  await page.getByText("标为已读").click();
  await expect(page.getByText("任务中心 · 0 未读")).toBeVisible();
  await page.getByText("打开对话").click();
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
});

test("Pi plugins require review and explicit Bot activation", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.getByRole("button", { name: "插件", exact: true }).click();
  await page.getByLabel("导入插件").setInputFiles({
    name: "bad.ts",
    mimeType: "text/plain",
    buffer: Buffer.from("export default 1"),
  });
  await page.getByText("检查插件").click();
  await expect(page.getByRole("alert")).toContainText("插件未能运行");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByText("试用文本统计示例").click();
  await expect(page.getByLabel("插件源码")).toHaveValue(/pi\.registerTool/);
  await expect(page.getByText("确认安装")).toHaveCount(0);
  await page.getByText("检查插件").click();
  await expect(page.getByText("text_stats", { exact: true })).toBeVisible();
  await expect(page.getByLabel("插件源码")).not.toBeEditable();
  const before = (await catalogCalls(page)).length;
  await page.getByText("确认安装").click();
  const toggle = page.getByRole("checkbox", { name: "启用 text-stats" });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();
  await page.getByText("查看源码").click();
  await expect(page.getByLabel("插件源码")).toHaveValue(/pi\.registerTool/);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByText("卸载", { exact: true }).click();
  await expect(toggle).toHaveCount(0);
  await expect(page.getByText(/尚未安装插件/)).toBeVisible();
  expect((await catalogCalls(page)).slice(before)).toEqual([
    "Automations.Invoke",
    "Automations.Invoke",
    "Automations.PluginSource",
    "Automations.Invoke",
    "Automations.Invoke",
  ]);
});

test("Pi defaults, local discovery, command completion and prompt preview", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.getByRole("button", { name: "技能", exact: true }).click();
  await expect(page.getByText("内置 · 提示词模板")).toBeVisible();
  const before = (await catalogCalls(page)).length;
  await page.getByText("发现本机 Pi 资源").click();
  await page.getByRole("button", { name: /weekly-review.*审阅/ }).click();
  await expect(page.getByText("Review this local fixture")).toBeVisible();
  expect((await catalogCalls(page)).slice(before)).toEqual([
    "Automations.DiscoverPiResources",
    "Automations.InspectSkill",
  ]);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "关闭设置" }).click();
  const box = page.getByLabel("消息输入框");
  await box.fill("/tra");
  await expect(page.getByRole("button", { name: /translate/ })).toBeVisible();
  await box.press("ArrowDown");
  await box.press("Enter");
  await expect(box).toHaveValue("/translate ");
  await box.fill("/translate English Hello");
  await expect(page.getByText("将展开模板 /translate")).toBeVisible();
  await page.getByRole("button", { name: "上下文", exact: true }).click();
  await expect(page.getByText("Translate to English · Hello")).toBeVisible();
  await box.fill("another draft");
  await expect(page.getByText("Translate to English · Hello")).toHaveCount(0);
});

test("Automatic web permissions and search failover settings stay separate from schedules", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("autoWeb", "1");
    localStorage.setItem("tools", "1");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const web = page.getByRole("button", { name: "联网设置" });
  await expect(web).toHaveText("自动联网");
  await page.getByRole("button", { name: "Bot · Test" }).click();
  await page.getByRole("button", { name: "管理联网" }).click();
  await expect(page.getByRole("switch", { name: "定时任务允许搜索网页" })).not.toBeChecked();
  await page.getByRole("switch", { name: "聊天自动搜索网页" }).click();
  await page.getByRole("button", { name: "更换搜索源" }).click();
  const primary = page.getByRole("combobox", { name: "首选搜索源" });
  const fallback = page.getByRole("combobox", { name: "备用搜索源" });
  await expect(primary).toHaveValue("duckduckgo");
  await expect(fallback).toHaveValue("auto");
  await primary.selectOption("brave");
  await fallback.selectOption("searxng");
  await page.getByLabel("SearXNG 实例地址").fill("https://search.example.org/search");
  const key = page.getByLabel("Brave Search API Key");
  await key.fill("synthetic");
  const save = page.getByRole("button", { name: "保存搜索设置" });
  await save.click();
  await expect(page.getByText(/搜索设置已保存/)).toBeVisible();
  await expect(key).toHaveValue("");
  await page.getByRole("button", { name: "关闭设置" }).click();
  await expect(web).toHaveText("自动读网页");
  await page.getByRole("button", { name: "Bot · Test" }).click();
  await page.getByRole("button", { name: "联网搜索", exact: true }).click();
  await page.getByRole("button", { name: "更换搜索源" }).click();
  await expect(primary).toHaveValue("brave");
  await expect(fallback).toHaveValue("searxng");
  await expect(key).toHaveAttribute("placeholder", /已保存/);
  await primary.selectOption("tavily");
  await page.getByLabel("删除已保存的 Brave Search 密钥").check();
  await page.getByLabel("Tavily API Key").fill("fixture");
  await fallback.selectOption("none");
  await save.click();
  await expect(page.getByText(/搜索设置已保存/)).toBeVisible();
  await expect(key).toHaveCount(0);
});

test("Bot collaboration pairs, reviews the exact handoff and opens both conversations", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("tools", "1");
    localStorage.setItem("team", "1");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await expect(page.getByLabel("Bot 协作")).toHaveCount(0);
  await page.getByRole("button", { name: "Bot · Test" }).click();
  const pair = page.getByLabel("与 资料员 互相委派");
  await pair.check();
  await expect(pair).toBeChecked();
  await page.getByRole("button", { name: "关闭设置" }).click();
  const input = page.getByLabel("消息输入框");
  await input.fill("整理参考资料");
  await page.getByLabel("Bot 协作").click();
  await page.getByRole("button", { name: /资料员.*核实来源/ }).click();
  await expect(input).toHaveValue(/^整理参考资料\n.*「资料员」/);
  await input.press("Enter");
  const timeline = page.getByLabel("工具调用记录");
  await expect(timeline).toContainText("委派给 资料员");
  await expect(timeline).toContainText("demo:research");
  await expect(timeline).toContainText("核实文献日期");
  await expect(timeline.getByText("本轮允许")).toHaveCount(0);
  await timeline.getByRole("button", { name: "确认委派" }).click();
  await timeline.getByRole("button", { name: /查看子任务/ }).click();
  await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
  await expect(page.getByText("委派任务", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /返回委派对话/ }).click();
  await expect(page.getByText("已汇总资料")).toBeVisible();
  await expect(timeline).toContainText("已返回结果");
});

for (const [mode, command, title, confirm] of [
  ["direct", "@资料员 #conv_source 核实文献日期", "发给 Bot", "确认发送"],
  ["session", "@conv_target 核实文献日期", "发送至会话", "确认发送"],
  ["reference", "#conv_source 核实文献日期", "只读引用", "确认引用"],
] as const) {
  test("Address picker routes an unpaired " + mode + " request", async ({ page }) => {
    await installBridge(page);
    await page.addInitScript(
      ([kind, expected]) => {
        localStorage.setItem("delivery", kind!);
        localStorage.setItem("expectedAddress", expected!);
      },
      [mode, command],
    );
    await page.goto("/");
    await page.getByRole("button", { name: "Alpha", exact: true }).click();
    const input = page.getByLabel("消息输入框");
    if (mode === "direct") {
      await page.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async (s: string) => localStorage.setItem("copied", s) },
        }),
      );
      await page.getByLabel("复制会话 ID").click();
      await expect.poll(() => page.evaluate(() => localStorage.getItem("copied"))).toBe("Alpha");
      await input.fill("@资");
      await expect(page.getByRole("button", { name: /资料员.*核实来源/ })).toBeVisible();
      await input.press("ArrowDown");
      await input.press("Tab");
      await expect(input).toHaveValue("@资料员 ");
      await input.pressSequentially("#");
      await page.getByRole("button", { name: /原始资料.*引用会话/ }).click();
      await input.pressSequentially("核实文献日期");
    } else {
      await input.fill("核实文献日期");
      await page
        .getByLabel(mode === "session" ? "发送给 Bot 或会话" : "引用会话", { exact: true })
        .click();
      await page
        .getByRole("button", {
          name: mode === "session" ? /项目进度.*发到会话/ : /原始资料.*引用会话/,
        })
        .click();
    }
    await expect(input).toHaveValue(command);
    await input.press("Enter");
    const timeline = page.getByLabel("工具调用记录");
    await expect(timeline).toContainText(title);
    await expect(timeline).toContainText("核实文献日期");
    if (mode !== "session") await expect(timeline).toContainText("摘录内容");
    await timeline.getByRole("button", { name: confirm }).click();
    if (mode === "reference") {
      await expect(timeline).toContainText("已引用");
      await expect(timeline.getByRole("button", { name: /查看子任务/ })).toHaveCount(0);
    } else
      await expect(
        timeline.getByRole("button", { name: mode === "session" ? /查看接收会话/ : /查看子任务/ }),
      ).toBeVisible();
  });
}

const previewID = "conv_550e8400-e29b-41d4-a716-446655440000";

async function pasteID(page: Page, id: string) {
  await page.getByLabel("消息输入框").evaluate((input, text) => {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", text);
    input.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }),
    );
  }, id);
}

for (const mode of ["session", "reference"] as const) {
  test("Pasted conversation preview lets the user choose " + mode, async ({ page }) => {
    const marker = mode === "session" ? "@" : "#";
    const task = mode === "session" ? "追问进展" : "总结要点";
    const command = marker + previewID + " " + task;
    await installBridge(page);
    await page.addInitScript(
      ([kind, expected]) => {
        localStorage.setItem("delivery", kind!);
        localStorage.setItem("expectedAddress", expected!);
      },
      [mode, command],
    );
    await page.goto("/");
    await page.getByRole("button", { name: "Alpha", exact: true }).click();
    const box = page.getByLabel("消息输入框");
    const card = page.getByRole("region", { name: "会话预览" });
    await pasteID(page, previewID);
    await expect(card).toContainText("迭代记录");
    await expect(card).toContainText("资料员");
    await expect(card).toContainText("周四确认交付日期");
    const send = page.getByRole("button", { name: "发送", exact: true });
    await expect(send).toBeDisabled();
    const to = card.getByRole("button", { name: "发送到此会话" });
    const quote = card.getByRole("button", { name: "引用此会话" });
    await expect(to).toHaveAttribute("aria-pressed", "false");
    await expect(quote).toHaveAttribute("aria-pressed", "false");
    await box.press("Enter");
    await box.pressSequentially(task);
    await expect(mode === "session" ? to : quote).toContainText("建议");
    await (mode === "session" ? quote : to).click();
    await (mode === "session" ? to : quote).click();
    await expect(box).toHaveValue(command);
    await expect(box).toBeFocused();
    const calls: string[] = await page.evaluate(() => Reflect.get(window, "workspaceCalls"));
    expect(calls.filter((method) => method === "Chat.Query.conversation.preview")).toHaveLength(1);
    expect(calls).not.toContain("Chat.StartRun");
    await box.press("Enter");
    await expect(
      page.getByRole("button", { name: mode === "session" ? "确认发送" : "确认引用" }),
    ).toBeVisible();
  });
}

test("Pasted conversation preview handles stale lookups and unusable sources", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const box = page.getByLabel("消息输入框");
  const card = page.getByRole("region", { name: "会话预览" });
  const other = (n: string) => previewID.slice(0, -1) + n;
  await box.fill(other("3"));
  await expect(card).toContainText("正在读取");
  await box.fill("#" + other("2") + " 总结");
  await expect(card.getByRole("button", { name: "引用此会话" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeDisabled();
  await card.getByRole("button", { name: "发送到此会话" }).click();
  await expect(box).toHaveValue("@" + other("2") + " 总结");
  await card.getByLabel("移除会话 ID").click();
  await expect(box).toHaveValue("总结");
  await expect(card).toHaveCount(0);
  await box.fill(other("4"));
  await expect(card).toContainText("正在生成");
  await box.fill(other("9"));
  await expect(card).toContainText("不存在或已被删除");
  await box.fill("参考资料");
  await pasteID(page, previewID);
  await expect(card).toContainText("迭代记录");
  await expect(card.getByRole("button", { name: "引用此会话" })).toContainText("建议");
  await card.getByRole("button", { name: "引用此会话" }).click();
  await expect(box).toHaveValue("#" + previewID + " 参考资料");
  await page.evaluate(() => window.dispatchEvent(new Event("release-preview")));
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "testCalls")))
    .toContain("old-preview-finished");
  await expect(card).toContainText("迭代记录");
  await expect(card).not.toContainText("过期请求");
});

test("Removing a conversation ID preserves the next text selection", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const box = page.getByLabel("消息输入框");
  const card = page.getByRole("region", { name: "会话预览" });
  await box.fill("@" + previewID + " 总结");
  await expect(card).toContainText("迭代记录");

  // Select the remaining text before the next frame, then replace it after paint.
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 10_000);
  await card.getByLabel("移除会话 ID").click();
  await expect(box).toHaveValue("总结");
  await expect(box).toBeFocused();
  await box.selectText();
  await page.clock.runFor(32);
  const next = previewID.slice(0, -1) + "4";
  await page.keyboard.insertText(next);
  await expect(box).toHaveValue(next);
  await expect(card).toContainText("正在生成");
});

async function openIntentComposer(page: Page) {
  await installBridge(page);
  await page.addInitScript((id) => {
    localStorage.setItem("com.kipivo.desktop.default-model.one", "demo:custom");
    localStorage.setItem("draft:Alpha", id + " 恢复的草稿");
  }, previewID);
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const box = page.getByLabel("消息输入框");
  const card = page.getByRole("region", { name: "会话预览" });
  await expect(box).toHaveValue(previewID + " 恢复的草稿");
  await expect(card).toContainText("迭代记录");
  const requests = async () =>
    (await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"))).filter(
      (x) => x === "Chat.Invoke.conversation.intent" || x === "Chat.StartRun",
    );
  return {
    box,
    card,
    requests,
    send: card.getByRole("button", { name: "发送到此会话" }),
    quote: card.getByRole("button", { name: "引用此会话" }),
  };
}

test("Intent keeps restored drafts and explicit addresses private", async ({ page }) => {
  const { box, requests } = await openIntentComposer(page);
  await page.clock.install();
  await page.clock.fastForward(1500);
  for (const draft of [previewID, "@" + previewID + " 提炼重点", "#" + previewID + " 总结"]) {
    await box.fill(draft);
    await page.clock.fastForward(1500);
  }
  expect(await requests()).toEqual([]);
});

test("Intent routes only a conversation task to the saved model", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("com.kipivo.desktop.intent-model.one", "demo:router:small");
    localStorage.setItem("expected-router", "router:small");
  });
  const { box, requests, send } = await openIntentComposer(page);
  await box.fill(previewID + " 把总结交给那边");
  await expect(send).toContainText("模型建议");
  expect(await requests()).toEqual(["Chat.Invoke.conversation.intent"]);
});

test("Intent gives the model priority over keywords and respects an explicit ask", async ({
  page,
}) => {
  const { box, requests, card, send, quote } = await openIntentComposer(page);
  await box.fill(previewID + " 把总结交给那边");
  await expect(quote).not.toContainText("建议");
  await expect(send).toContainText("模型建议");
  await box.fill(previewID + " 总结一下再决定");
  await expect(card).toContainText("请选择发送或引用");
  await expect(card).not.toContainText("建议");
  await box.fill(previewID + " 暂时断网，帮我总结");
  await expect(quote).toContainText("本地建议");
  expect(await requests()).toEqual(Array(3).fill("Chat.Invoke.conversation.intent"));
});

test("Intent debounces edits, keeps Enter blocked and lets the user override", async ({ page }) => {
  const { box, requests, quote, send } = await openIntentComposer(page);
  await box.fill("提炼");
  await pasteID(page, previewID);
  await box.fill(previewID + " 提炼重点");
  await expect(quote).toContainText("模型建议");
  await expect(quote).toHaveAttribute("aria-pressed", "false");
  await expect(box).toHaveValue(previewID + " 提炼重点");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeDisabled();
  await box.press("Enter");
  await send.click();
  await expect(box).toHaveValue("@" + previewID + " 提炼重点");
  await expect(send).toHaveAttribute("aria-pressed", "true");
  expect(await requests()).toEqual(["Chat.Invoke.conversation.intent"]);
});

test("Intent ignores late answers and fails back to manual selection", async ({ page }) => {
  const { box, card, requests, send, quote } = await openIntentComposer(page);
  await box.fill(previewID + " 等一下");
  await expect.poll(requests).toHaveLength(1);
  await box.fill(previewID + " 总结");
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "testCalls")))
    .toContain("old-intent-aborted");
  await page.evaluate(() => window.dispatchEvent(new Event("release-intent")));
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "testCalls")))
    .toContain("old-intent-finished");
  await expect(quote).toContainText("模型建议");
  await expect(send).not.toContainText("建议");
  await box.fill(previewID + " 替我问问那边");
  await expect(send).toContainText("模型建议");
  await box.fill(previewID + " 看看这个");
  await expect(card).toContainText("请选择发送或引用");
  await expect(card).not.toContainText("建议");
  await box.fill(previewID + " 暂时断网");
  await expect(card).toContainText("请手动选择");
  await quote.click();
  await expect(box).toHaveValue("#" + previewID + " 暂时断网");
  expect(await requests()).toEqual(Array(5).fill("Chat.Invoke.conversation.intent"));
});

for (const accept of [true, false]) {
  test(
    "Inline memory review preserves the reply and draft on " + (accept ? "save" : "dismiss"),
    async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem("question", "以后文档默认使用中文。");
        localStorage.setItem("answer", "这份文档会使用中文。");
        localStorage.setItem("memory-proposal", String(Date.now() + 900000));
      });
      const { input, actions } = await scheduleChat(page);
      const review = page.getByRole("region", { name: "记忆建议" });
      await expect(review).toContainText("文档默认使用中文");
      await expect(page.getByText("1 条待确认记忆")).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem("memory-choice"))).toBeNull();
      await page.getByRole("button", { name: "Beta", exact: true }).click();
      await expect(review).toHaveCount(0);
      await page.getByRole("button", { name: "Alpha", exact: true }).click();
      await input.fill("下一条草稿");
      await expect(review).toBeVisible();
      await review.getByRole("button", { name: accept ? "记入长期记忆" : "忽略" }).click();
      await expect(review).toHaveCount(0);
      await expect(page.getByText("1 条待确认记忆")).toHaveCount(0);
      await expect(input).toHaveValue("下一条草稿");
      await expect(page.getByText("这份文档会使用中文。")).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem("memory-choice"))).toBe(String(accept));
      expect(await actions()).toEqual([]);
    },
  );
}

test("Expired inline memory suggestion disappears without a decision", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    localStorage.setItem("question", "以后文档默认使用中文。");
    localStorage.setItem("answer", "好的。");
    localStorage.setItem("memory-proposal", String(Date.now() + 900000));
  });
  await scheduleChat(page);
  const review = page.getByRole("region", { name: "记忆建议" });
  await expect(review).toBeVisible();
  await page.clock.fastForward(901000);
  await expect(review).toHaveCount(0);
  await expect(page.getByText("1 条待确认记忆")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("memory-choice"))).toBeNull();
});

test("Inline next steps can be dismissed and selected as a new message", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("question", "请整理这份资料。");
    localStorage.setItem("answer", "资料已经整理完成。");
    localStorage.setItem("next-steps", String(Date.now() + 900000));
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const review = page.getByRole("region", { name: "后续建议" });
  await expect(review).toContainText("可以继续");
  await review.getByRole("button", { name: "北京天气如何" }).click();
  await expect(review).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("next-steps-dismissed")))
    .toBe("next");
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "testCalls"))).toContain("send");
});

test("Expired inline next steps disappear without a decision", async ({ page }) => {
  await page.clock.install();
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("question", "请整理这份资料。");
    localStorage.setItem("answer", "资料已经整理完成。");
    localStorage.setItem("next-steps", String(Date.now() + 900000));
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const review = page.getByRole("region", { name: "后续建议" });
  await expect(review).toBeVisible();
  await page.clock.fastForward(901000);
  await expect(review).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("next-steps-dismissed"))).toBeNull();
});

test("Task plan, memory review and model call snapshot", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("memory-suggestion", "yes"));
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await expect(page.getByText("1 条待确认记忆")).toBeVisible();
  await page.getByRole("button", { name: "目标与计划" }).click();
  const dialog = page.getByRole("dialog", { name: "目标与计划" });
  await dialog.getByLabel("目标", { exact: true }).fill("可恢复任务");
  await dialog.getByText("添加步骤").click();
  await dialog.getByLabel("步骤 1", { exact: true }).fill("检查记录");
  await dialog.getByRole("button", { name: "当前步骤 1" }).click();
  await expect(dialog.getByText("进行中", { exact: true })).toBeVisible();
  await dialog.getByLabel("完成步骤 1").check();
  await expect(dialog.getByText("进行中", { exact: true })).toHaveCount(0);
  await dialog.getByText("保存计划").click();
  await expect(dialog.getByText(/已保存，后续/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("memory-choice"))).toBeNull();
  await dialog.getByText("记入长期记忆").click();
  await expect(dialog.getByText(/已保存到当前 Bot/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("memory-choice"))).toBe("true");
  await page.keyboard.press("Escape");
  await expect(page.getByText("可恢复任务")).toBeVisible();
  await expect(page.getByText("1 条待确认记忆")).toHaveCount(0);
  await page.getByRole("button", { name: "调用记录" }).click();
  await page.getByText("加载更早的记录").click();
  await expect(page.getByText("对话 · earlier-model · 完成")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("expanded-call"))).toBeNull();
  await page.getByText("对话 · test-model · 完成").click();
  await expect(page.getByText(/reply-42/)).toBeVisible();
  await expect(page.getByText(/原文 1 条 · 摘要 4 条/)).toBeVisible();
  await expect(page.getByText(/输出上限 自动（由服务决定）/)).toBeVisible();
});

test("Review a plan revision and explicitly replace a remembered preference", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("saved-memory", "yes");
    localStorage.setItem("memory-suggestion", "yes");
  });
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByRole("button", { name: "目标与计划" }).click();
  const dialog = page.getByRole("dialog", { name: "目标与计划" });
  const goal = dialog.getByRole("textbox", { name: "目标", exact: true });
  await goal.fill("第一版");
  await dialog.getByText("保存计划").click();
  await expect(dialog.getByText("当前版本 1")).toBeVisible();
  await goal.fill("第二版");
  await dialog.getByText("保存计划").click();
  await dialog.getByText("查看上一版").click();
  await expect(dialog.getByText("版本 1 · 第一版")).toBeVisible();
  await dialog.getByText("载入为草稿").click();
  await expect(goal).toHaveValue("第一版");
  await expect(dialog.getByText("当前版本 2")).toBeVisible();
  await dialog.getByLabel("记忆保存方式").selectOption("old-note");
  await dialog.getByText("确认替换").click();
  await expect(dialog.getByText(/已替换旧记忆/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("memory-replaced"))).toBe("old-note");
});

test("Parallel work requires distinct selected models and explicit synthesis", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("com.kipivo.desktop.default-model.one", "demo:custom");
    localStorage.setItem("parallel-test", "yes");
  });
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByRole("button", { name: "并行任务" }).click();
  const dialog = page.getByRole("dialog", { name: "并行任务" });
  await dialog.getByRole("button", { name: "对比并综合" }).click();
  await dialog.getByLabel("本次任务", { exact: true }).fill("核对两份意见");
  const secondary = dialog.getByLabel("模型 2 ID", { exact: true });
  await secondary.fill("custom");
  await expect(dialog.getByRole("button", { name: "确认并执行" })).toBeDisabled();
  await secondary.fill("other");
  await dialog.getByLabel("本次 Token 总预算").fill("24000");
  await dialog.getByText(/工作区并发上限/).click();
  await dialog.getByLabel("单模型", { exact: true }).fill("2");
  await dialog.getByRole("button", { name: "应用上限" }).click();
  await expect(dialog.getByText(/已应用至当前工作区/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("parallel-start"))).toBeNull();
  await dialog.getByRole("button", { name: "确认并执行" }).click();
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("parallel-start") ?? "null")),
  ).toMatchObject({
    webScope: "",
    tokenLimit: 24000,
    work: {
      mode: "synthesize",
      targets: [
        { providerId: "demo", modelId: "custom" },
        { providerId: "demo", modelId: "other" },
      ],
    },
  });
});

test("A regular send uses the shared budget once and keeps the composer approval flow", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("com.kipivo.desktop.default-model.one", "demo:custom");
    localStorage.setItem("parallel-test", "yes");
  });
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  const draft = page.getByLabel("消息输入框");
  await draft.fill("@资料员 @审校员 核对意见");
  await page.getByRole("button", { name: "并行任务" }).click();
  const dialog = page.getByRole("dialog", { name: "并行任务" });
  await dialog.getByLabel("本次 Token 总预算").fill("25000");
  await dialog.getByRole("button", { name: "应用至下一次发送" }).click();
  await expect(draft).toHaveValue("@资料员 @审校员 核对意见");
  await expect(page.getByText(/下次发送预算 · 25000/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("parallel-start"))).toBeNull();
  await draft.press("Enter");
  await expect(page.getByText(/下次发送预算/)).toHaveCount(0);
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("parallel-start") ?? "null")),
  ).toEqual({ tokenLimit: 25000, webScope: "" });
  await draft.fill("再提问");
  await draft.press("Enter");
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("parallel-start") ?? "null")))
    .toEqual({ webScope: "" });
});

test("Plan history pages results, gates each risk and retries a lost acknowledgement", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  const history = page.getByRole("dialog", { name: "计划执行记录" });
  await history.getByRole("button", { name: "查看结果" }).click();
  const body = page.getByRole("dialog", { name: "已保存的结果" });
  await body.getByRole("button", { name: "继续读取" }).click();
  await expect(body.getByText("校验完成")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(body).toHaveCount(0);
  await expect(history).toBeVisible();
  await history.getByRole("button", { name: "预览续跑" }).click();
  const review = page.getByRole("dialog", { name: "确认续跑" });
  await expect(review.getByText(/最多新增 1 次/)).toBeVisible();
  const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(calls.filter((name) => name === "Tasks.Query.history")).toHaveLength(1);
  expect(calls.filter((name) => name === "Tasks.PreviewAttempt")).toHaveLength(1);
  expect(calls.filter((name) => name === "Tasks.Query.artifact")).toHaveLength(2);
  expect(calls).not.toContain("Tasks.SubmitAttempt");
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
  await expect(history).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("task-submission"))).toBeNull();
  await history.getByRole("button", { name: "预览续跑" }).click();
  const submit = review.getByRole("button", { name: "确认续跑" });
  const checks = review.getByRole("checkbox");
  await expect(checks).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    await expect(submit).toBeDisabled();
    await checks.nth(i).press("Space");
  }
  await submit.press("Enter");
  await expect(review.getByRole("alert")).toBeVisible();
  const req = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("task-submission") ?? "{}"),
  );
  expect(req).toMatchObject({
    source: { taskId: "plan-one", sourceRunId: "initial", conversationId: "Alpha" },
    acknowledgedCallIds: ["u"],
    restartCancelledStepIds: ["second"],
    restartStoppedTask: true,
    previewHash: "preview",
  });
  await submit.click();
  await expect(review).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("task-acknowledged")))
    .toBe("yes");
  await page.keyboard.press("Escape");
  await page.getByText("Beta", { exact: true }).click();
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  await expect(history.getByText(/暂无记录/)).toBeVisible();
});

test("Plan history clears a stale pinned attempt only on retry", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("moved-attempt", "yes"));
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  const history = page.getByRole("dialog", { name: "计划执行记录" });
  await history.getByRole("button", { name: "上一次" }).click();
  await expect(history.getByRole("alert")).toBeVisible();
  await expect(history.getByText(/第 2 次执行/)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("stale-attempt"))).toBe(
    JSON.stringify(["plan-one", "previous"]),
  );
  await history.getByRole("button", { name: "重试" }).click();
  await expect(history.getByText(/第 2 次执行/)).toBeVisible();
  const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(calls.filter((m) => m === "Tasks.Query.history")).toHaveLength(3);
  expect(calls).not.toContain("Tasks.SubmitAttempt");
});

test("Plan history keeps an explicit conflict separate from a lost receipt", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("conflicting-receipt", "yes"));
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  await page.getByRole("button", { name: "预览续跑" }).click();
  const review = page.getByRole("dialog", { name: "确认续跑" });
  const checks = review.getByRole("checkbox");
  for (let i = 0; i < 3; i++) await checks.nth(i).check();
  await review.getByRole("button", { name: "确认续跑" }).click();
  await expect(review.getByRole("alert")).toContainText("请求状态冲突");
  const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(calls.filter((name) => name === "Tasks.SubmitAttempt")).toHaveLength(1);
  expect(calls).not.toContain("Chat.Query.run.receipt");
});

for (const receipt of ["accepted", "lost"]) {
  test(`Plan history follows a delayed ${receipt} receipt after dismissal`, async ({ page }) => {
    await installBridge(page);
    await page.goto("/");
    await page.evaluate((mode) => localStorage.setItem("delayed-resume", mode), receipt);
    await page.getByText("Alpha", { exact: true }).click();
    await page.getByRole("button", { name: "执行记录", exact: true }).click();
    await page.getByRole("button", { name: "预览续跑" }).click();
    const review = page.getByRole("dialog", { name: "确认续跑" });
    const checks = review.getByRole("checkbox");
    for (let i = 0; i < 3; i++) await checks.nth(i).check();
    await review.getByRole("button", { name: "确认续跑" }).click();
    await expect(review.getByText("提交中…")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(review).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "计划执行记录" })).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event("release-resume")));
    await expect(page.getByText("续跑已完成", { exact: true })).toBeVisible();
    const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
    expect(calls.filter((method) => method === "Tasks.SubmitAttempt")).toHaveLength(1);
  });
}

test("Plan history previews and submits replay after plan revision", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem(
      "task-plan:Alpha",
      JSON.stringify({
        anchor: "msg-1",
        revision: 2,
        goal: "整理交付",
        steps: [
          { id: "first", text: "整理资料" },
          { id: "second", text: "补充交付结论" },
        ],
      }),
    );
  });
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  const history = page.getByRole("dialog", { name: "计划执行记录" });
  await history.getByRole("button", { name: "按新版计划重放" }).click();
  const review = page.getByRole("dialog", { name: "确认重放计划" });
  await expect(review.getByText(/复用 1 步，最多新增 1 次模型调用/)).toBeVisible();
  const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(calls.filter((name) => name === "Tasks.Query.state")).toHaveLength(1);
  expect(calls.filter((name) => name === "Tasks.Query.history")).toHaveLength(1);
  expect(calls.filter((name) => name === "Tasks.PreviewAttempt")).toHaveLength(1);
  expect(calls).not.toContain("Tasks.SubmitAttempt");
  await review.getByRole("button", { name: "确认重放" }).click();
  await expect(review).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem("task-replay-submission") ?? "null")),
    )
    .toMatchObject({
      source: { taskId: "plan-one", sourceRunId: "initial", conversationId: "Alpha" },
      previewHash: "replay-preview",
    });
});

test("Task Center follows producers, compares saved versions and restores without spending", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Beta", { exact: true }).click();
  await page.getByLabel("消息输入框").fill("leave this draft here");
  await page.getByRole("button", { name: "任务中心" }).click();
  const center = page.getByRole("dialog", { name: "任务中心" });
  await expect(center.getByText("本地校验")).toBeVisible();
  await center.getByLabel("筛选来源对话").selectOption("Beta");
  await expect(center.getByText(/还没有符合条件/)).toBeVisible();
  await center.getByLabel("筛选来源对话").selectOption("");
  await page.evaluate(() => localStorage.setItem("trace-gap", "yes"));
  await center.getByRole("button", { name: "查看轨迹" }).click();
  const trace = page.getByRole("dialog", { name: "执行轨迹" });
  await expect(trace.getByText("第 2 波")).toBeVisible();
  await expect(trace.getByText("缺少 #2 至 #2")).toBeVisible();
  const loaded = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(loaded.filter((m) => m === "Tasks.Query.inspect")).toHaveLength(1);
  expect(loaded).not.toContain("Tasks.Query.trace");
  await page.evaluate(() => localStorage.removeItem("trace-gap"));
  await trace.getByRole("button", { name: "重新核对" }).click();
  await expect(trace.getByText("步骤结束")).toBeVisible();
  await trace.getByRole("button", { name: "来源记录" }).click();
  await expect(trace.getByText(/第 1 次 · 首次执行/)).toBeVisible();
  await trace.getByRole("button", { name: "对比执行" }).click();
  const compare = page.getByRole("dialog", { name: "对比执行" });
  await expect(compare.getByText("指令改变 · 新调用")).toBeVisible();
  const before = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(before.filter((m) => ["Tasks.Query.plans", "Tasks.Query.artifact"].includes(m))).toEqual(
    [],
  );
  await compare.getByRole("button", { name: "对比计划指令" }).click();
  await expect(compare.getByText(/核对原文/)).toBeVisible();
  await expect(compare.getByText(/核对新版/)).toBeVisible();
  const row = compare
    .getByRole("list", { name: "历史计划指令" })
    .getByRole("listitem")
    .filter({ hasText: "核对原文" });
  await expect(row).toContainText("核对新版");
  const expanded = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(expanded.filter((m) => m === "Tasks.Query.plans")).toHaveLength(1);
  await compare.getByRole("button", { name: "对比报告" }).click();
  await compare.getByRole("button", { name: "继续读取" }).click();
  await expect(compare.getByText("校验完成")).toBeVisible();
  await compare.getByRole("button", { name: "查看第 1 次轨迹" }).click();
  await trace.getByRole("button", { name: "恢复此版计划" }).click();
  const restore = page.getByRole("dialog", { name: "恢复历史计划" });
  await expect(restore.getByText(/核对原文/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(restore).toHaveCount(0);
  await expect(trace).toBeVisible();
  await trace.getByRole("button", { name: "恢复此版计划" }).click();
  await restore.getByRole("button", { name: "确认保存为新修订" }).click();
  await expect(center.getByText(/已恢复为新修订/)).toBeVisible();
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("restored-source") ?? "null")),
  ).toEqual({
    historicalRunId: "initial",
    latest: {
      conversationId: "Alpha",
      taskId: "plan-one",
      sourceRunId: "revised",
      expectedRevision: 17,
    },
  });
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("消息输入框")).toHaveValue("leave this draft here");
  const calls = await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"));
  expect(
    calls.filter((m) =>
      ["Chat.StartRun", "Tasks.SubmitAttempt", "Chat.Invoke.branch.select"].includes(m),
    ),
  ).toEqual([]);
});

test("Task Center ignores a late snapshot after switching attempts", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  await page.getByRole("button", { name: "查看轨迹" }).click();
  const trace = page.getByRole("dialog", { name: "执行轨迹" });
  await expect(trace.getByText(/计划 v2 · 执行 revised/)).toBeVisible();
  await page.evaluate(() => localStorage.setItem("delay-inspection", "yes"));
  await trace.getByRole("button", { name: "刷新", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("awaiting-inspection")))
    .toBe("yes");
  await trace.getByRole("button", { name: "上一次" }).click();
  await expect(trace.getByText(/计划 v1 · 执行 initial/)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("release-inspection")));
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("awaiting-inspection")))
    .toBeNull();
  await expect(trace.getByText(/计划 v1 · 执行 initial/)).toBeVisible();
  await expect(trace.getByRole("button", { name: "下一次" })).toBeEnabled();
  await expect(trace.getByText(/计划 v2 · 执行 revised/)).toHaveCount(0);
});

test("Task Center pins later trace pages and reuses the first page", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("long-trace", "1"));
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  await page.getByRole("button", { name: "查看轨迹" }).click();
  const trace = page.getByRole("dialog", { name: "执行轨迹" });
  const list = trace.getByRole("region", { name: "事件序列" });
  await expect(list.getByRole("listitem")).toHaveCount(64);
  const pages = async () =>
    (await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"))).filter(
      (m) => m === "Tasks.Query.trace",
    );
  expect(await pages()).toHaveLength(0);
  await list.getByRole("button", { name: "后续事件" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByText("#66", { exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "查看新事件" })).toBeVisible();
  await list.getByRole("button", { name: "回到开头" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(64);
  expect(await pages()).toHaveLength(1);
  await trace.getByRole("button", { name: "上一次" }).click();
  await expect(trace.getByText(/第 1 次 · 首次执行/)).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(64);
  expect(await pages()).toHaveLength(1);
});

test("Task Center clears comparison and saved results when a session is revoked", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  await page.getByRole("button", { name: "查看轨迹" }).click();
  await page.getByRole("button", { name: "对比执行" }).click();
  const compare = page.getByRole("dialog", { name: "对比执行" });
  await compare.getByRole("button", { name: "对比计划指令" }).click();
  await expect(compare.getByText(/核对原文/)).toBeVisible();
  await compare.getByRole("button", { name: "对比报告" }).click();
  await compare.getByRole("button", { name: "继续读取" }).click();
  await expect(compare.getByText("校验完成")).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem("signed-out", "1");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/核对原文|校验完成/)).toHaveCount(0);
});

test("Task Center reconciles a missed hint on focus and stops only the displayed run", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const center = page.getByRole("dialog", { name: "任务中心" });
  await expect(center.getByText("本地校验")).toBeVisible();
  await center.getByLabel("筛选任务状态").selectOption("active");
  await expect(center.getByText(/还没有符合条件/)).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem("center-live", "live-1");
    window.dispatchEvent(new Event("focus"));
  });
  await center.getByRole("button", { name: "停止", exact: true }).click();
  await page.evaluate(() => {
    localStorage.setItem("center-live", "live-2");
    window.dispatchEvent(
      new CustomEvent("chat:run-event", { detail: { runId: "live-2", seq: 3 } }),
    );
  });
  await expect(center.getByRole("button", { name: "确认停止" })).toHaveCount(0);
  await center.getByRole("button", { name: "停止", exact: true }).click();
  await center.getByRole("button", { name: "确认停止" }).click();
  await expect(center.getByText(/已请求停止/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("center-stop"))).toBe("live-2");
});

test("Active chat drains duplicate hints in pages and recovers a reset and a missed terminal hint", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("delta-seq", "3"));
  await page.getByText("Alpha", { exact: true }).click();
  await expect(page.getByText("strea", { exact: true })).toBeVisible();
  const snapshots = async () =>
    (await page.evaluate<string[]>(() => Reflect.get(window, "workspaceCalls"))).filter(
      (m) => m === "Chat.Query.conversation.get",
    ).length;
  const count = await snapshots();
  await page.evaluate(() => {
    localStorage.setItem("delta-seq", "5");
    for (const seq of [5, 5, 4]) {
      window.dispatchEvent(new CustomEvent("chat:run-event", { detail: { runId: "live", seq } }));
    }
  });
  await expect(page.getByText("streami", { exact: true })).toBeVisible();
  expect(await snapshots()).toBe(count);
  await page.evaluate(() => {
    localStorage.setItem("delta-seq", "6");
    window.dispatchEvent(new Event("online"));
  });
  await expect(page.getByText("streamin", { exact: true })).toBeVisible();
  expect(await snapshots()).toBe(count + 1);
  await page.evaluate(() => {
    localStorage.setItem("delta-seq", "7");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByText("streaming", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).not.toContain(
    "Chat.StartRun",
  );
});
