import { usageReport, usageRequest } from "./usage";
import { billingOverview, billingOffer } from "./billing";
import {
  invitationToken,
  invitedWorkspaceRole,
  workspace,
  workspaceMember,
  workspaceRole,
} from "./workspaces";
import {
  botTemplate,
  notification,
  quietHours,
  searchInput,
  searchResult,
  snippet,
  snippetFields,
} from "./productivity";
import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  preferenceFields,
  providerCredential,
  saveProviderCredential,
  usageSummary,
  workspacePreferenceFields,
} from "./settings";
import { webhookDelivery, webhookProvider, webhookSettings, webhookTrigger } from "./webhooks";
import { quickApprovalAction } from "./terminal";
import { fileIds, fileKind, fileLibraryItem } from "./files";
import { connectProvider, mcpServer, mcpTool, saveMcpServer } from "./integrations";
import {
  approval,
  approvalEffect,
  approvalMode,
  approvalAnswers,
  approvalRule,
  approvalTarget,
  bot,
  botActivity,
  botFields,
  botMessage,
  cloudTurnStatus,
} from "./bot";
import {
  channelBinding,
  channelLink,
  channelProvider,
  memory,
  memoryFields,
  memorySuggestion,
  suggestionContent,
  routine,
  routineFields,
  skill,
  skillFields,
} from "./bot-settings";
import { expoPushToken, pushLocale, pushPlatform } from "./push";
import {
  artifactKind,
  capabilities,
  runnerLabels,
  checkpointRestoreStatus,
  deliveryMode,
  errorCode,
  eventCursor,
  executorName,
  id,
  label,
  mergeStrategy,
  modelName,
  prompt,
  profileLabel,
  reviewComment,
  reviewCommentInput,
  runEvent,
  runFlowMode,
  runInputText,
  runStatus,
  runTimings,
  sha,
} from "./run";

import {
  browserFrame,
  browserInput,
  configureSandboxComputer,
  sandboxComputer,
  takeoverLease,
  takeoverLeaseState,
} from "./sandbox";

import { issueApiKey, issueSettings } from "./issues";
import { promptLinkReference, promptLinkTarget, promptLinkText } from "./prompt-link";

const rpc = oc.errors({
  INVALID_RUN_TRANSITION: {
    status: 409,
    data: z.object({ code: z.literal("invalid_run_transition") }),
  },
  STALE_HEAD: { status: 409, data: z.object({ code: z.literal("stale_head") }) },
  MERGE_STRATEGY_UNSUPPORTED: {
    status: 409,
    data: z.object({ code: z.literal("merge_strategy_unsupported") }),
  },
  CHECKPOINT_INVALID: { status: 409, data: z.object({ code: z.literal("checkpoint_invalid") }) },
  CHECKPOINT_FAILED: { status: 409, data: z.object({ code: z.literal("checkpoint_failed") }) },
  TRUNCATED_DIFF_UNCONFIRMED: {
    status: 409,
    data: z.object({ code: z.literal("truncated_diff_unconfirmed") }),
  },
});
const empty = z.object({});
const workspaceId = z.object({ workspaceId: id });
const projectId = z.object({ projectId: id });
const pathRuleInput = projectId.extend({
  globPattern: z.string().trim().min(1).max(200),
  minApproverRole: z.enum(["maintainer", "owner"]),
  requireManualAsk: z.boolean(),
});
const projectPathRule = pathRuleInput.extend({ id, createdAt: z.iso.datetime() });
const taskId = z.object({ taskId: id });
const runId = z.object({ runId: id });
const botId = z.strictObject({ botId: id });
const approvalId = z.strictObject({ approvalId: id });
const time = z.iso.datetime();
const projectFields = z.object({
  name: label,
  repoUrl: z.string().trim().min(1).max(2_000),
  defaultBranch: label,
  requiredLabels: runnerLabels.optional(),
});
const project = projectFields.extend({
  id,
  workspaceId: id,
  mergeStrategy: mergeStrategy.default("squash"),
  reviewerBotId: id.nullable().optional(),
  defaultModel: modelName.nullable().optional(),
  defaultApprovalMode: approvalMode.nullable().optional(),
});
const binding = z.object({ runnerId: id, projectId: id, localPath: z.string().min(1).max(4096) });
const bindingLinkInput = z.union([
  z.strictObject({ projectId: id, localPath: binding.shape.localPath }),
  z.strictObject({
    repoUrl: projectFields.shape.repoUrl,
    defaultBranch: projectFields.shape.defaultBranch,
    name: label.optional(),
    localPath: binding.shape.localPath,
  }),
]);
const runner = z.object({
  id,
  workspaceId: id,
  name: label,
  kind: z.enum(["local", "sandbox"]),
  capabilities: capabilities.nullable(),
  labels: runnerLabels.optional(),
  lastSeenAt: time.nullable(),
  online: z.boolean(),
  tokenPrefix: z.string().nullable(),
  away: z.boolean().optional(),
});
const runnerRegistration = z.object({
  runnerId: id,
  runnerToken: z.string(),
  tokenPrefix: z.string(),
});
const taskFields = z.object({
  title: label,
  prompt,
  fileIds: fileIds.optional(),
  requiredLabels: runnerLabels.optional(),
});
const task = taskFields.extend({ id, projectId: id, status: z.enum(["open", "closed"]) });
const run = z.object({
  id,
  taskId: id,
  fileIds: fileIds.optional(),
  projectId: id.optional(),
  workspaceId: id.optional(),
  botId: id.nullable().optional(),
  messageId: id.nullable().optional(),
  parentRunId: id.nullable(),
  parentMessageId: id.nullable().optional(),
  subagentLabel: label.nullable().optional(),
  runnerId: id.nullable(),
  executor: executorName,
  flowMode: runFlowMode.optional(),
  profile: profileLabel.nullable().optional(),
  model: modelName.nullable(),
  branch: z.string().nullable(),
  baseSha: sha.nullable(),
  headSha: sha.nullable(),
  mergedSha: sha.nullable(),
  deliveryMode: deliveryMode.optional(),
  checkpointSha: sha.nullable().optional(),
  timings: runTimings.nullable().optional(),
  checkpointRestoreStatus: checkpointRestoreStatus.nullable().optional(),
  checkpointRestoreBranch: z.string().nullable().optional(),
  checkpointRestoreError: errorCode.nullable().optional(),
  status: runStatus,
  feedback: z.string().nullable(),
  summary: z.string().nullable(),
  errorCode: errorCode.nullable(),
  createdAt: time,
  startedAt: time.nullable(),
  finishedAt: time.nullable(),
});
const artifact = z.object({
  kind: artifactKind,
  content: z.string(),
  truncated: z.boolean(),
  fileId: id.nullable().optional(),
});

const currentPassword = z.string().min(1).max(128);
const passkeyProofAction = z.enum(["delete", "disable_2fa", "enroll_passkey", "remove_passkey"]);
const passkeyToken = z.string().regex(/^[a-z0-9_-]{43}$/i);
const passwordFactor = z.strictObject({
  kind: z.enum(["totp", "recovery"]),
  password: currentPassword,
  code: z.string().trim().min(6).max(32),
});
const passkeyProof = z.union([
  z.strictObject({ kind: z.literal("passkey"), token: passkeyToken }),
  passwordFactor,
]);

export const contract = {
  account: {
    security: rpc
      .input(empty)
      .output(z.object({ hasPassword: z.boolean(), twoFactorEnabled: z.boolean().optional() })),
    listSessions: rpc.input(empty).output(
      z.array(
        z.object({
          id,
          createdAt: time,
          expiresAt: time,
          userAgent: z.string().nullable(),
          ipAddress: z.string().nullable(),
          current: z.boolean(),
        }),
      ),
    ),
    revokeSession: rpc.input(z.strictObject({ sessionId: id })).output(empty),
    revokeOtherSessions: rpc.input(empty).output(empty),
    changePassword: rpc
      .input(
        z.strictObject({
          currentPassword,
          newPassword: z.string().min(12).max(128),
          revokeOtherSessions: z.boolean().optional(),
        }),
      )
      .output(empty),
    startPasskeyProof: rpc.input(z.strictObject({ action: passkeyProofAction })).output(
      z.strictObject({
        challenge: passkeyToken,
        rpId: z.string(),
        timeout: z.number(),
        userVerification: z.literal("required"),
        allowCredentials: z.array(z.object({ id: z.string(), type: z.literal("public-key") })),
      }),
    ),
    finishPasskeyProof: rpc
      .input(
        z.strictObject({
          action: passkeyProofAction,
          challenge: passkeyToken,
          response: z.object({ id: z.string().max(2048) }).passthrough(),
        }),
      )
      .output(z.strictObject({ token: passkeyToken })),
    preparePasskeyManagement: rpc
      .input(
        z.strictObject({
          action: z.enum(["enroll_passkey", "remove_passkey"]),
          proof: passwordFactor.extend({ password: currentPassword.optional() }),
        }),
      )
      .output(z.strictObject({ token: passkeyToken })),
    disableTwoFactor: rpc.input(z.strictObject({ proof: passkeyProof })).output(empty),
    delete: rpc
      .input(
        z.strictObject({
          confirm: z.literal("DELETE"),
          password: currentPassword.optional(),
          proof: passkeyProof.optional(),
        }),
      )
      .output(empty),
  },
  usage: { summary: oc.input(usageRequest).output(usageReport) },
  billing: {
    overview: oc.input(z.strictObject({ workspaceId: id })).output(billingOverview),
    checkout: oc
      .input(z.strictObject({ workspaceId: id, offer: billingOffer }))
      .output(z.strictObject({ url: z.url() })),
    portal: oc.input(z.strictObject({ workspaceId: id })).output(z.strictObject({ url: z.url() })),
  },
  files: {
    list: rpc
      .input(
        workspaceId.extend({
          kind: fileKind.optional(),
          cursor: id.optional(),
          limit: z.number().int().min(1).max(50).default(20),
        }),
      )
      .output(z.object({ items: z.array(fileLibraryItem), nextCursor: id.nullable() })),
    delete: rpc.input(workspaceId.extend({ fileId: id })).output(empty),
  },
  search: { query: rpc.input(searchInput).output(z.array(searchResult)) },
  notifications: {
    list: rpc
      .input(
        workspaceId.extend({
          before: id.optional(),
          limit: z.number().int().min(1).max(50).default(20),
        }),
      )
      .output(
        z.object({
          items: z.array(notification),
          unread: z.number().int(),
          nextCursor: id.nullable(),
        }),
      ),
    markRead: rpc.input(workspaceId.extend({ notificationId: id })).output(empty),
    markAllRead: rpc.input(workspaceId).output(empty),
    quietHours: rpc.input(empty).output(quietHours.nullable()),
    saveQuietHours: rpc
      .input(z.object({ hours: quietHours.nullable() }))
      .output(quietHours.nullable()),
  },
  snippets: {
    list: rpc.input(workspaceId).output(z.array(snippet)),
    create: rpc.input(snippetFields.extend({ workspaceId: id })).output(snippet),
    update: rpc
      .input(
        snippetFields
          .partial()
          .extend({ workspaceId: id, snippetId: id })
          .refine(({ slug, title, template, scope }) =>
            [slug, title, template, scope].some((field) => field !== undefined),
          ),
      )
      .output(snippet),
    remove: rpc.input(workspaceId.extend({ snippetId: id })).output(empty),
  },
  workspaces: {
    list: rpc.input(empty).output(z.array(workspace)),
    create: rpc.input(z.object({ name: label })).output(workspace),
    delete: rpc.input(workspaceId).output(empty),
    listMembers: rpc.input(workspaceId).output(z.array(workspaceMember)),
    inviteMember: rpc
      .input(
        workspaceId.extend({
          email: z.string().trim().toLowerCase().pipe(z.email()),
          role: invitedWorkspaceRole,
          sendEmail: z.boolean().optional(),
        }),
      )
      .output(z.object({ url: z.url(), expiresAt: time, emailSent: z.boolean() })),
    acceptInvitation: rpc.input(z.strictObject({ token: invitationToken })).output(workspace),
    updateMemberRole: rpc
      .input(workspaceId.extend({ userId: id, role: workspaceRole }))
      .output(empty),
    removeMember: rpc.input(workspaceId.extend({ userId: id })).output(empty),
    transferOwnership: rpc.input(workspaceId.extend({ toUserId: id })).output(empty),
  },
  bots: {
    runtimeOptions: rpc.input(workspaceId).output(z.strictObject({ cloudEnabled: z.boolean() })),
    list: rpc.input(workspaceId).output(z.array(bot)),
    get: rpc.input(botId).output(bot),
    create: rpc.input(botFields.extend({ workspaceId: id })).output(bot),
    update: rpc.input(botFields.partial().extend({ botId: id })).output(bot),
    delete: rpc.input(botId).output(empty),
    activity: rpc.input(workspaceId).output(botActivity),
    template: rpc.input(botId).output(botTemplate),
    importTemplate: rpc.input(workspaceId.extend({ template: botTemplate })).output(bot),
    organize: rpc
      .input(
        botId.extend({ pinned: z.boolean().optional(), snoozedUntil: time.nullable().optional() }),
      )
      .output(bot),
  },
  messages: {
    turn: rpc.input(botId.extend({ messageId: id })).output(
      z.strictObject({
        status: cloudTurnStatus,
        reply: botMessage.nullable(),
        approvalId: id.nullable(),
        runId: id.nullable(),
      }),
    ),
    list: rpc
      .input(botId.extend({ before: id.optional(), anchor: id.optional() }))
      .output(z.array(botMessage)),
    stop: rpc.input(botId.extend({ messageId: id })).output(empty),
    send: rpc
      .input(
        botId.extend({
          content: prompt,
          dispatch: z.boolean().optional(),
          projectId: id.optional(),
          requiredLabels: runnerLabels.optional(),
          flowMode: runFlowMode.optional(),
          profile: profileLabel.optional(),
          executor: executorName.optional(),
          model: modelName.optional(),
          fileIds: fileIds.optional(),
        }),
      )
      .output(z.strictObject({ message: botMessage, runId: id.nullable() })),
  },
  webhooks: {
    list: rpc.input(botId).output(z.array(webhookTrigger)),
    create: rpc
      .input(webhookSettings.extend({ botId: id, provider: webhookProvider }))
      .output(webhookTrigger.extend({ secret: z.string() })),
    update: rpc.input(webhookSettings.extend({ triggerId: id })).output(webhookTrigger),
    rotate: rpc
      .input(z.strictObject({ triggerId: id }))
      .output(webhookTrigger.extend({ secret: z.string() })),
    configureIssues: rpc
      .input(
        z.strictObject({
          triggerId: id,
          issues: issueSettings,
          apiKey: issueApiKey.optional(),
        }),
      )
      .output(webhookTrigger),
    deliveries: rpc.input(z.strictObject({ triggerId: id })).output(z.array(webhookDelivery)),
  },
  approvals: {
    list: rpc.input(botId).output(z.array(approval)),
    listWorkspace: rpc
      .input(workspaceId.extend({ pending: z.boolean().optional(), before: id.optional() }))
      .output(z.array(approval)),
    listRun: rpc.input(runId).output(z.array(approval)),
    get: rpc.input(approvalId).output(approval),
    quickDecide: rpc.input(approvalId.extend({ decision: quickApprovalAction })).output(approval),
    decide: rpc
      .input(
        approvalId.extend({
          decision: z.enum(["approve", "reject"]),
          addAllow: z.boolean().optional(),
          addBlock: z.boolean().optional(),
          note: runInputText.optional(),
          answers: approvalAnswers.optional(),
          confirmTruncated: z.boolean().optional(),
          confirmIssueTransition: z.boolean().optional(),
          deliveryMode: deliveryMode.optional(),
          feedback: prompt.optional(),
          inlineComments: z.array(reviewCommentInput).max(50).optional(),
        }),
      )
      .output(approval),
  },
  approvalRules: {
    list: rpc.input(workspaceId).output(z.array(approvalRule)),
    upsert: rpc
      .input(workspaceId.extend({ target: approvalTarget, effect: approvalEffect }))
      .output(approvalRule),
    remove: rpc.input(z.strictObject({ ruleId: id })).output(empty),
  },
  routines: {
    list: rpc.input(botId).output(z.array(routine)),
    listWorkspace: rpc.input(workspaceId).output(
      z.strictObject({
        routines: z.array(routine.extend({ botName: label })),
        reports: z
          .array(
            z.strictObject({
              id,
              botId: id,
              botName: label,
              runId: id.nullable(),
              runnerId: id.nullable(),
              summary: z.string().max(1000),
              createdAt: time,
            }),
          )
          .max(50),
      }),
    ),
    create: rpc.input(routineFields.extend({ botId: id })).output(routine),
    update: rpc.input(routineFields.partial().extend({ routineId: id })).output(routine),
    remove: rpc.input(z.strictObject({ routineId: id })).output(empty),
  },
  memories: {
    listSuggestions: rpc.input(workspaceId).output(z.array(memorySuggestion)),
    resolveSuggestion: rpc
      .input(
        z.strictObject({
          suggestionId: id,
          decision: z.enum(["accept", "dismiss"]),
          editedContent: suggestionContent.optional(),
        }),
      )
      .output(memorySuggestion),
    list: rpc.input(workspaceId.extend({ botId: id.optional() })).output(z.array(memory)),
    create: rpc.input(memoryFields).output(memory),
    remove: rpc.input(z.strictObject({ memoryId: id })).output(empty),
  },
  settings: {
    get: rpc.input(workspaceId).output(
      z.object({
        account: preferenceFields,
        workspace: workspacePreferenceFields,
        effective: preferenceFields,
      }),
    ),
    saveAccount: rpc.input(preferenceFields.partial()).output(preferenceFields),
    saveWorkspace: rpc
      .input(workspacePreferenceFields.partial().extend({ workspaceId: id }))
      .output(workspacePreferenceFields),
    listCredentials: rpc.input(empty).output(z.array(providerCredential)),
    addCredential: rpc.input(saveProviderCredential).output(providerCredential),
    testCredential: rpc.input(z.strictObject({ credentialId: id })).output(empty),
    removeCredential: rpc.input(z.strictObject({ credentialId: id })).output(empty),
    usage: rpc.input(workspaceId).output(usageSummary),
  },
  mcp: {
    list: rpc.input(z.strictObject({ workspaceId: id.optional() })).output(z.array(mcpServer)),
    save: rpc.input(saveMcpServer).output(mcpServer),
    connect: rpc.input(connectProvider).output(mcpServer),
    remove: rpc.input(z.strictObject({ serverId: id })).output(empty),
    discover: rpc.input(z.strictObject({ serverId: id })).output(z.array(mcpTool)),
    capabilities: rpc.input(botId).output(z.array(id)),
    setCapability: rpc.input(botId.extend({ serverId: id, enabled: z.boolean() })).output(empty),
  },
  skills: {
    list: rpc.input(workspaceId).output(z.array(skill)),
    create: rpc.input(skillFields).output(skill),
    import: rpc
      .errors({
        SKILL_SOURCE_INVALID: {
          status: 400,
          data: z.object({ code: z.literal("skill_source_invalid") }),
        },
        SKILL_FETCH_FAILED: {
          status: 502,
          data: z.object({ code: z.literal("skill_fetch_failed") }),
        },
        SKILL_TOO_LARGE: { status: 413, data: z.object({ code: z.literal("skill_too_large") }) },
        SKILL_NAME_CONFLICT: {
          status: 409,
          data: z.object({ code: z.literal("skill_name_conflict") }),
        },
      })
      .input(z.strictObject({ workspaceId: id, source: z.string().trim().min(1).max(2000) }))
      .output(skill),
    update: rpc
      .input(skillFields.omit({ workspaceId: true, createdByBotId: true }).extend({ skillId: id }))
      .output(skill),
    remove: rpc.input(z.strictObject({ skillId: id })).output(empty),
  },
  sandbox: {
    list: rpc.input(workspaceId).output(z.array(sandboxComputer)),
    configure: rpc.input(configureSandboxComputer).output(sandboxComputer.nullable()),
    observe: rpc.input(z.strictObject({ approvalId: id })).output(browserFrame),
    takeover: rpc.input(takeoverLease).output(takeoverLeaseState),
    renew: rpc.input(takeoverLease).output(takeoverLeaseState),
    input: rpc.input(takeoverLease.extend({ input: browserInput })).output(empty),
    release: rpc.input(takeoverLease).output(empty),
  },
  channels: {
    list: rpc.input(botId).output(z.array(channelBinding)),
    providers: rpc.input(botId).output(z.array(channelProvider)),
    createLink: rpc
      .input(botId.extend({ provider: channelProvider.optional() }))
      .output(channelLink),
    unbind: rpc.input(z.strictObject({ bindingId: id })).output(empty),
  },
  runners: {
    list: rpc.input(workspaceId).output(z.array(runner)),
    register: rpc.input(workspaceId.extend({ name: label })).output(runnerRegistration),
    revoke: rpc.input(z.object({ runnerId: id })).output(empty),
  },
  projects: {
    createPromptLink: rpc
      .input(z.strictObject({ projectId: id, text: promptLinkText }))
      .output(promptLinkReference),
    resolvePromptLink: rpc
      .input(promptLinkTarget)
      .output(z.object({ projectId: id, workspaceId: id, text: prompt })),
    listPathRules: rpc.input(projectId).output(z.array(projectPathRule)),
    savePathRule: rpc.input(pathRuleInput).output(projectPathRule),
    removePathRule: rpc.input(projectId.extend({ ruleId: id })).output(empty),
    get: rpc.input(projectId).output(project),
    list: rpc.input(workspaceId).output(z.array(project)),
    create: rpc
      .input(
        workspaceId.merge(projectFields).extend({
          mergeStrategy: mergeStrategy.optional(),
          reviewerBotId: id.nullable().optional(),
          defaultModel: modelName.nullable().optional(),
          defaultApprovalMode: approvalMode.nullable().optional(),
        }),
      )
      .output(project),
    update: rpc
      .input(
        projectId
          .extend({
            mergeStrategy: mergeStrategy.optional(),
            requiredLabels: runnerLabels.optional(),
            reviewerBotId: id.nullable().optional(),
            defaultModel: modelName.nullable().optional(),
            defaultApprovalMode: approvalMode.nullable().optional(),
          })
          .refine(
            (input) =>
              input.requiredLabels !== undefined ||
              input.mergeStrategy !== undefined ||
              input.reviewerBotId !== undefined ||
              input.defaultModel !== undefined ||
              input.defaultApprovalMode !== undefined,
          ),
      )
      .output(project),
  },
  binding: {
    list: rpc.input(projectId).output(z.array(binding)),
    link: rpc.input(bindingLinkInput).output(binding.extend({ project })),
    unlink: rpc.input(projectId).output(empty),
  },
  tasks: {
    list: rpc.input(projectId).output(z.array(task)),
    create: rpc.input(projectId.merge(taskFields)).output(task),
  },
  runs: {
    pendingReviews: rpc.input(empty).output(
      z
        .array(
          z.object({
            workspaceId: id,
            projectId: id,
            taskId: id,
            runId: id,
            title: label,
            checks: z.enum(["passed", "failed", "unavailable"]),
          }),
        )
        .max(5),
    ),
    list: rpc.input(taskId).output(z.array(run)),
    get: rpc.input(runId).output(run),
    listWorkspace: rpc
      .input(
        workspaceId.extend({
          projectId: id.optional(),
          status: runStatus.optional(),
          limit: z.number().int().min(1).max(100).default(30),
        }),
      )
      .output(z.array(run)),
    dispatch: rpc
      .input(
        workspaceId
          .merge(projectId)
          .merge(taskFields.omit({ fileIds: true }))
          .extend({
            executor: executorName,
            model: modelName.optional(),
            flowMode: runFlowMode.optional(),
          }),
      )
      .output(run),
    create: rpc
      .input(
        taskId.extend({
          executor: executorName,
          profile: profileLabel.optional(),
          model: modelName.optional(),
          flowMode: runFlowMode.optional(),
        }),
      )
      .output(run),
    steer: rpc
      .input(runId.extend({ message: runInputText }))
      .output(z.strictObject({ inputId: id })),
    queueFollowUp: rpc
      .input(runId.extend({ message: runInputText }))
      .output(z.strictObject({ inputId: id })),
    cancel: rpc.input(runId).output(run),
    approve: rpc
      .input(
        runId.extend({
          headSha: sha,
          confirmTruncated: z.boolean().optional(),
          deliveryMode: deliveryMode.default("squash"),
        }),
      )
      .output(run),
    followUp: rpc.input(runId.extend({ feedback: prompt })).output(run),
    restoreCheckpoint: rpc.input(runId).output(run),
    reject: rpc
      .input(
        runId
          .extend({
            feedback: prompt.optional(),
            inlineComments: z.array(reviewCommentInput).max(50).optional(),
          })
          .refine(({ feedback, inlineComments }) => !!feedback || !!inlineComments?.length),
      )
      .output(run),
    listReviewComments: rpc.input(runId).output(z.array(reviewComment)),
    resolveConflict: rpc.input(runId).output(run),
    retry: rpc.input(runId).output(run),
    listArtifacts: rpc.input(runId).output(z.array(artifact)),
  },
  pushTokens: {
    register: rpc
      .input(
        z.object({
          platform: pushPlatform,
          token: expoPushToken,
          locale: pushLocale.optional(),
          runProgress: z.boolean().optional(),
        }),
      )
      .output(empty),
    unregister: rpc.input(z.object({ token: expoPushToken })).output(empty),
  },
  listEvents: rpc.input(runId.extend({ afterSeq: eventCursor })).output(z.array(runEvent)),
};

export type RpcInput = import("@orpc/contract").InferContractRouterInputs<typeof contract>;
export type RpcOutput = import("@orpc/contract").InferContractRouterOutputs<typeof contract>;
