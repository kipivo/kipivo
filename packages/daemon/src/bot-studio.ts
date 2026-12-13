import { createHash, randomUUID } from "node:crypto";
import { implement, ORPCError } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { redactSecrets, type ModelProviderProfile } from "@kipivo/core";
import type {
  Bot,
  BotSummary,
  BotUsagePolicy,
  BotGuideSave,
  BotGuide,
} from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";
import type { ProviderRegistry } from "./provider-config.js";
import { reviewBot, sensitiveNote, lessonText } from "./bot-review.js";

type Scope = { workspaceId: string; botId: string };
type Stats = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
type Profiles = Pick<ProviderRegistry, "listWithStatus">;
function day(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
export function profileIdentity(profile: ModelProviderProfile) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        profile.name,
        profile.provider,
        profile.modelId,
        profile.baseUrl,
        profile.secretKeyName,
      ]),
    )
    .digest("hex");
}
function revision(profiles: ModelProviderProfile[]) {
  return createHash("sha256")
    .update(JSON.stringify(profiles.map(profileIdentity)))
    .digest("hex");
}
function valid(ok: unknown): asserts ok {
  if (!ok) throw new ORPCError("PRECONDITION_FAILED", { message: "BOT_STUDIO_STALE" });
}
export class BotStudio {
  private active = new Map<string, number>();
  constructor(
    readonly db: SqliteStorage,
    readonly providers: Profiles,
    private now = () => new Date(),
  ) {}
  bot(input: Scope) {
    const bot = this.db.bots.get(input.workspaceId, input.botId);
    if (!bot || bot.disabled) throw new ORPCError("NOT_FOUND");
    return bot;
  }
  usage(input: Scope) {
    const bot = this.bot(input);
    const profiles = this.providers.listWithStatus();
    const { policy, identities } = this.db.botStudio.policy(bot);
    const confirmed = new Set(
      profiles.filter((p) => identities.has(profileIdentity(p))).map((p) => p.name),
    );
    const staleProfiles = [
      ...new Set([
        ...policy.rates.map((r) => r.profile),
        ...(policy.lightProfile ? [policy.lightProfile] : []),
      ]),
    ].filter((name) => !confirmed.has(name));
    const date = new Date(this.now()),
      today = day(date);
    date.setDate(date.getDate() - 29);
    return {
      today,
      profiles: profiles.map(({ name, provider, modelId, baseUrl, hasApiKey }) => ({
        name,
        provider,
        modelId,
        baseUrl: baseUrl ? new URL(baseUrl).origin : undefined,
        hasApiKey,
      })),
      staleProfiles,
      profileRevision: revision(profiles),
      policy: {
        ...policy,
        lightProfile:
          policy.lightProfile && confirmed.has(policy.lightProfile) ? policy.lightProfile : null,
        rates: policy.rates.filter((r) => confirmed.has(r.profile)),
      },
      rows: this.db.botStudio.usage(bot, day(date)),
    };
  }
  configure(input: Scope & { profileRevision: string; policy: BotUsagePolicy; confirm: true }) {
    const bot = this.bot(input),
      p = input.policy;
    const profiles = this.providers.listWithStatus();
    valid(input.profileRevision === revision(profiles));
    const light = profiles.find((f) => f.name === p.lightProfile);
    valid(input.confirm && (!p.lightProfile || light?.hasApiKey));
    valid(
      new Set(p.rates.map((r) => r.profile)).size === p.rates.length &&
        p.rates.every((r) => profiles.some((f) => f.name === r.profile)),
    );
    if (p.dailyUsd !== null)
      valid(
        [bot.modelProfile, p.lightProfile].every(
          (name) => !name || p.rates.some((r) => r.profile === name && r.input + r.output > 0),
        ),
      );
    this.db.runInTransaction(() => {
      valid(this.db.botStudio.policy(bot).policy.revision === p.revision);
      this.db.botStudio.configure(
        bot,
        { ...p, revision: p.revision + 1 },
        profiles
          .filter((f) => f === light || p.rates.some((r) => r.profile === f.name))
          .map(profileIdentity),
      );
    });
    return this.usage(input);
  }
  // Only explicit, short, plain chat requests may use the secondary profile. Jobs and tool runs stay pinned.
  route(bot: Bot, question: string, enabled: boolean) {
    if (
      !enabled ||
      question.length > 180 ||
      /[\n`]|分析|规划|设计|重构|调试|审查|代码|对比|实现|推理|explain|analy[sz]|refactor|debug|design|implement|review|compare|plan|code|reason/iu.test(
        question,
      )
    )
      return bot.modelProfile;
    const { policy, identities } = this.db.botStudio.policy(bot);
    if (!policy.lightProfile) return bot.modelProfile;
    const profile = this.providers.listWithStatus().find((f) => f.name === policy.lightProfile);
    if (!profile?.hasApiKey || !identities.has(profileIdentity(profile)))
      throw new Error("BOT_ROUTE_STALE");
    return profile.name;
  }
  // Check immediately before each provider call, including subsequent tool rounds.
  start(
    bot: Bot,
    profile: ModelProviderProfile,
    projectId: string | null,
    kind: "chat" | "run",
    chars: number,
  ) {
    const today = day(this.now());
    const { policy, identities } = this.db.botStudio.policy(bot);
    const rate = identities.has(profileIdentity(profile))
      ? policy.rates.find((r) => r.profile === profile.name)
      : undefined;
    const active = this.active.get(bot.id) ?? 0;
    if (policy.dailyTokens !== null || policy.dailyUsd !== null) {
      const rows = this.db.botStudio.usage(bot, today).filter((r) => r.day === today);
      if (
        active ||
        (policy.dailyTokens !== null &&
          rows.reduce((s, r) => s + r.input + r.output, 0) >= policy.dailyTokens) ||
        (policy.dailyUsd !== null &&
          (!rate ||
            !(rate.input + rate.output) ||
            rows.some((r) => r.unpriced > 0) ||
            rows.reduce((s, r) => s + r.usd, 0) >= policy.dailyUsd))
      )
        throw new Error("BOT_BUDGET");
    }
    this.active.set(bot.id, active + 1);
    let ended = false;
    return (stats?: Stats, outputChars = 0) => {
      if (ended) return;
      ended = true;
      const left = (this.active.get(bot.id) ?? 1) - 1;
      if (left) this.active.set(bot.id, left);
      else this.active.delete(bot.id);
      const count = (n?: number) => (Number.isSafeInteger(n) && n! > 0 ? n! : 0);
      const reported = count(stats?.input) + count(stats?.cacheRead) + count(stats?.cacheWrite);
      const input = reported || Math.max(1, Math.ceil(chars / 3));
      const output = count(stats?.output) || Math.ceil(outputChars / 3);
      this.db.botStudio.record(bot, {
        day: today,
        profile: profile.name,
        model: profile.modelId,
        projectId,
        kind,
        input,
        output,
        estimated: !reported || (!count(stats?.output) && outputChars > 0) ? 1 : 0,
        unpriced: rate ? 0 : 1,
        usd: rate ? (rate.input * input + rate.output * output) / 1e6 : 0,
      });
    };
  }
  summary(
    input: Scope & { threadId: string; projectIds: string[]; query?: string },
    skip: readonly string[] = [],
  ): BotSummary {
    const bot = this.bot(input);
    valid(
      !this.db.bots.archived(bot, input.threadId) &&
        input.projectIds.every((id) => bot.folders.some((f) => f.id === id)),
    );
    const rows = this.db.botStudio
      .recall(bot, input.threadId, input.projectIds)
      .filter((r) => !skip.includes(r.turnId));
    const query = input.query?.toLowerCase();
    const highlights = rows.filter((row) =>
      query
        ? (row.answer + " " + row.question).toLowerCase().includes(query)
        : row.runId ||
          /决定|约定|确认|下一步|完成|必须|结论|decid|agreed|next step|must|done/iu.test(
            row.answer + row.question,
          ),
    );
    const selected = query
      ? highlights
      : [...new Set([...rows.slice(0, 2), ...rows.slice(-2), ...highlights, ...rows])];
    const seen = new Set(selected.slice(0, 10));
    return {
      count: rows.length,
      notes: rows
        .filter((r) => seen.has(r))
        .reverse()
        .map((r) => ({
          ...r,
          question: redactSecrets(r.question).slice(0, 100),
          answer: redactSecrets(r.answer).slice(0, 200),
        })),
    };
  }
  guideDraft(input: Scope & { projectId: string; runId: string }) {
    const bot = this.bot(input);
    const group = reviewBot(this.db, bot, [], input.projectId).report.repeats.find(
      (g) => g.runs[0]?.runId === input.runId,
    );
    valid(group && group.successful === group.runs.length && group.automation !== "restricted");
    const texts = group.runs
      .slice(0, 4)
      .map((r) => lessonText(this.db.getRun(r.runId)?.summary ?? ""))
      .filter(Boolean);
    return [...new Set(texts)].join("\n").slice(0, 1024);
  }
  saveGuide(input: BotGuideSave) {
    return this.db.runInTransaction(() => {
      const bot = this.bot(input),
        store = this.db.botStudio;
      valid(input.confirm && bot.folders.some((f) => f.id === input.projectId));
      const content = input.title + " " + input.body;
      valid(redactSecrets(content) === content && !sensitiveNote.test(content));
      const guides = store.guides(bot);
      const old = guides.find((g) => g.id === input.edit?.id);
      if (input.edit)
        valid(
          old &&
            old.version === input.edit.version &&
            old.projectId === input.projectId &&
            old.sourceRunId === input.sourceRunId,
        );
      else {
        const report = reviewBot(this.db, bot, [], input.projectId).report;
        valid(
          report.repeats.some(
            (g) =>
              g.runs[0]?.runId === input.sourceRunId &&
              g.successful === g.runs.length &&
              g.automation !== "restricted",
          ),
        );
      }
      valid(
        !guides.some(
          (g) =>
            g.id !== old?.id &&
            (g.sourceRunId === input.sourceRunId ||
              (g.projectId === input.projectId && g.title === input.title)),
        ),
      );
      valid(!input.enabled || guides.filter((g) => g.enabled && g.id !== old?.id).length < 6);
      const guide: BotGuide = {
        id: old?.id ?? randomUUID(),
        version: (old?.version ?? 0) + 1,
        projectId: input.projectId,
        sourceRunId: input.sourceRunId,
        title: input.title,
        body: input.body,
        enabled: input.enabled,
      };
      valid(store.saveGuide(bot, guide));
      return guide;
    });
  }
  followUps(input: Scope) {
    const bot = this.bot(input),
      now = this.now().getTime();
    const goals = this.db.botJobs
      .list(bot.workspaceId, bot.id)
      .filter(
        (j) =>
          !["completed", "cancelled", "draft"].includes(j.status) &&
          (j.status === "blocked" || Date.parse(j.updatedAt) < now - 3 * 86400000),
      )
      .map((j) => ({ kind: "goal" as const, id: j.id, updatedAt: j.updatedAt }));
    const checks = reviewBot(this.db, bot, [])
      .report.issues.filter((i) => i.reason === "check_failed" && i.runs.length >= 2)
      .map((i) => ({
        kind: "check" as const,
        id: i.runs[0]!.runId,
        updatedAt: i.runs[0]!.updatedAt,
      }));
    const approvals = this.db
      .listApprovals(bot.workspaceId)
      .filter((a) => a.status === "pending" && Date.parse(a.expiresAt) > now)
      .map((a) => ({ kind: "approval" as const, id: a.runId, updatedAt: a.createdAt }));
    return [...approvals, ...goals, ...checks].slice(0, 10);
  }
}
export function studioRouter(studio: BotStudio) {
  const api = implement(coreContract.botStudio);
  return api.router({
    usage: api.usage.handler(({ input }) => studio.usage(input)),
    configure: api.configure.handler(({ input }) => studio.configure(input)),
    summary: api.summary.handler(({ input }) => studio.summary(input)),
    guideDraft: api.guideDraft.handler(({ input }) => studio.guideDraft(input)),
    guides: api.guides.handler(({ input }) => studio.db.botStudio.guides(studio.bot(input))),
    saveGuide: api.saveGuide.handler(({ input }) => studio.saveGuide(input)),
    removeGuide: api.removeGuide.handler(({ input }) => {
      valid(
        input.confirm &&
          studio.db.botStudio.removeGuide(studio.bot(input), input.id, input.version),
      );
      return true;
    }),
    followUps: api.followUps.handler(({ input }) => studio.followUps(input)),
  });
}
