import { isContractProcedure } from "@orpc/contract";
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
  notification,
  quietHours,
  searchInput,
  searchResult,
  snippet,
  snippetFields,
} from "./productivity";
import { z } from "zod";
import {
  preferenceFields,
  providerCredential,
  saveProviderCredential,
  usageSummary,
  workspacePreferenceFields,
} from "./settings";
import { webhookDelivery, webhookProvider, webhookSettings, webhookTrigger } from "./webhooks";
import { fileKind, fileLibraryItem } from "./files";
import { connectProvider, mcpServer, mcpTool, saveMcpServer } from "./integrations";
import { approvalMode } from "./bot";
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
  capabilities,
  runnerLabels,
  id,
  label,
  mergeStrategy,
  modelName,
  projectKind,
  prompt,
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
import {
  empty,
  workspaceId,
  projectId,
  botId,
  time,
  read,
  limitedRead,
  write,
  sensitive,
  runnerWrite,
  defaultErrorRead,
  defaultErrorWrite,
} from "./rpc-base";
import { botContracts } from "./rpc-bots";
import { approvalContracts } from "./rpc-approvals";
import { runContracts } from "./rpc-runs";
import type { RpcOperation } from "./rpc-base";

const pathRuleInput = projectId.extend({
  globPattern: z.string().trim().min(1).max(200),
  minApproverRole: z.enum(["maintainer", "owner"]),
  requireManualAsk: z.boolean(),
});
const projectPathRule = pathRuleInput.extend({ id, createdAt: z.iso.datetime() });
const projectFields = z.object({
  name: label,
  repoUrl: z.string().trim().min(1).max(2_000),
  defaultBranch: label,
  requiredLabels: runnerLabels.optional(),
});
const project = z.object({
  id,
  workspaceId: id,
  kind: projectKind.default("git"),
  name: label,
  repoUrl: z.string().trim().min(1).max(2_000).nullable(),
  defaultBranch: label.nullable(),
  requiredLabels: runnerLabels.optional(),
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
  z.strictObject({
    kind: z.literal("directory"),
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
  ...botContracts,
  ...approvalContracts,
  ...runContracts,
  account: {
    security: read
      .input(empty)
      .output(z.object({ hasPassword: z.boolean(), twoFactorEnabled: z.boolean().optional() })),
    listSessions: read.input(empty).output(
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
    revokeSession: write.input(z.strictObject({ sessionId: id })).output(empty),
    revokeOtherSessions: write.input(empty).output(empty),
    changePassword: sensitive
      .input(
        z.strictObject({
          currentPassword,
          newPassword: z.string().min(12).max(128),
          revokeOtherSessions: z.boolean().optional(),
        }),
      )
      .output(empty),
    startPasskeyProof: write.input(z.strictObject({ action: passkeyProofAction })).output(
      z.strictObject({
        challenge: passkeyToken,
        rpId: z.string(),
        timeout: z.number(),
        userVerification: z.literal("required"),
        allowCredentials: z.array(z.object({ id: z.string(), type: z.literal("public-key") })),
      }),
    ),
    finishPasskeyProof: sensitive
      .input(
        z.strictObject({
          action: passkeyProofAction,
          challenge: passkeyToken,
          response: z.object({ id: z.string().max(2048) }).passthrough(),
        }),
      )
      .output(z.strictObject({ token: passkeyToken })),
    preparePasskeyManagement: sensitive
      .input(
        z.strictObject({
          action: z.enum(["enroll_passkey", "remove_passkey"]),
          proof: passwordFactor.extend({ password: currentPassword.optional() }),
        }),
      )
      .output(z.strictObject({ token: passkeyToken })),
    disableTwoFactor: sensitive.input(z.strictObject({ proof: passkeyProof })).output(empty),
    delete: sensitive
      .input(
        z.strictObject({
          confirm: z.literal("DELETE"),
          password: currentPassword.optional(),
          proof: passkeyProof.optional(),
        }),
      )
      .output(empty),
  },
  usage: { summary: defaultErrorRead.input(usageRequest).output(usageReport) },
  billing: {
    overview: defaultErrorRead.input(z.strictObject({ workspaceId: id })).output(billingOverview),
    checkout: defaultErrorWrite
      .input(z.strictObject({ workspaceId: id, offer: billingOffer }))
      .output(z.strictObject({ url: z.url() })),
    portal: defaultErrorWrite
      .input(z.strictObject({ workspaceId: id }))
      .output(z.strictObject({ url: z.url() })),
  },
  files: {
    list: read
      .input(
        workspaceId.extend({
          kind: fileKind.optional(),
          cursor: id.optional(),
          limit: z.number().int().min(1).max(50).default(20),
        }),
      )
      .output(z.object({ items: z.array(fileLibraryItem), nextCursor: id.nullable() })),
    delete: write.input(workspaceId.extend({ fileId: id })).output(empty),
  },
  search: { query: read.input(searchInput).output(z.array(searchResult)) },
  notifications: {
    list: read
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
    markRead: write.input(workspaceId.extend({ notificationId: id })).output(empty),
    markAllRead: write.input(workspaceId).output(empty),
    quietHours: read.input(empty).output(quietHours.nullable()),
    saveQuietHours: write
      .input(z.object({ hours: quietHours.nullable() }))
      .output(quietHours.nullable()),
  },
  snippets: {
    list: read.input(workspaceId).output(z.array(snippet)),
    create: write.input(snippetFields.extend({ workspaceId: id })).output(snippet),
    update: write
      .input(
        snippetFields
          .partial()
          .extend({ workspaceId: id, snippetId: id })
          .refine(({ slug, title, template, scope }) =>
            [slug, title, template, scope].some((field) => field !== undefined),
          ),
      )
      .output(snippet),
    remove: write.input(workspaceId.extend({ snippetId: id })).output(empty),
  },
  workspaces: {
    list: read.input(empty).output(z.array(workspace)),
    create: write.input(z.object({ name: label })).output(workspace),
    delete: write.input(workspaceId).output(empty),
    listMembers: limitedRead.input(workspaceId).output(z.array(workspaceMember)),
    inviteMember: write
      .input(
        workspaceId.extend({
          email: z.string().trim().toLowerCase().pipe(z.email()),
          role: invitedWorkspaceRole,
          sendEmail: z.boolean().optional(),
        }),
      )
      .output(z.object({ url: z.url(), expiresAt: time, emailSent: z.boolean() })),
    acceptInvitation: write.input(z.strictObject({ token: invitationToken })).output(workspace),
    updateMemberRole: write
      .input(workspaceId.extend({ userId: id, role: workspaceRole }))
      .output(empty),
    removeMember: write.input(workspaceId.extend({ userId: id })).output(empty),
    transferOwnership: write.input(workspaceId.extend({ toUserId: id })).output(empty),
  },
  webhooks: {
    list: read.input(botId).output(z.array(webhookTrigger)),
    create: write
      .input(webhookSettings.extend({ botId: id, provider: webhookProvider }))
      .output(webhookTrigger.extend({ secret: z.string() })),
    update: write.input(webhookSettings.extend({ triggerId: id })).output(webhookTrigger),
    rotate: write
      .input(z.strictObject({ triggerId: id }))
      .output(webhookTrigger.extend({ secret: z.string() })),
    configureIssues: write
      .input(
        z.strictObject({
          triggerId: id,
          issues: issueSettings,
          apiKey: issueApiKey.optional(),
        }),
      )
      .output(webhookTrigger),
    deliveries: read.input(z.strictObject({ triggerId: id })).output(z.array(webhookDelivery)),
  },
  routines: {
    list: read.input(botId).output(z.array(routine)),
    listWorkspace: limitedRead.input(workspaceId).output(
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
    create: write.input(routineFields.extend({ botId: id })).output(routine),
    update: write.input(routineFields.partial().extend({ routineId: id })).output(routine),
    remove: write.input(z.strictObject({ routineId: id })).output(empty),
  },
  memories: {
    listSuggestions: limitedRead.input(workspaceId).output(z.array(memorySuggestion)),
    resolveSuggestion: write
      .input(
        z.strictObject({
          suggestionId: id,
          decision: z.enum(["accept", "dismiss"]),
          editedContent: suggestionContent.optional(),
        }),
      )
      .output(memorySuggestion),
    list: read.input(workspaceId.extend({ botId: id.optional() })).output(z.array(memory)),
    create: write.input(memoryFields).output(memory),
    remove: write.input(z.strictObject({ memoryId: id })).output(empty),
  },
  settings: {
    get: read.input(workspaceId).output(
      z.object({
        account: preferenceFields,
        workspace: workspacePreferenceFields,
        effective: preferenceFields,
      }),
    ),
    saveAccount: write.input(preferenceFields.partial()).output(preferenceFields),
    saveWorkspace: write
      .input(workspacePreferenceFields.partial().extend({ workspaceId: id }))
      .output(workspacePreferenceFields),
    listCredentials: read.input(empty).output(z.array(providerCredential)),
    addCredential: write.input(saveProviderCredential).output(providerCredential),
    testCredential: write.input(z.strictObject({ credentialId: id })).output(empty),
    removeCredential: write.input(z.strictObject({ credentialId: id })).output(empty),
    usage: read.input(workspaceId).output(usageSummary),
  },
  mcp: {
    list: read.input(z.strictObject({ workspaceId: id.optional() })).output(z.array(mcpServer)),
    save: write.input(saveMcpServer).output(mcpServer),
    connect: write.input(connectProvider).output(mcpServer),
    remove: write.input(z.strictObject({ serverId: id })).output(empty),
    discover: limitedRead.input(z.strictObject({ serverId: id })).output(z.array(mcpTool)),
    capabilities: read.input(botId).output(z.array(id)),
    setCapability: write.input(botId.extend({ serverId: id, enabled: z.boolean() })).output(empty),
  },
  skills: {
    list: read.input(workspaceId).output(z.array(skill)),
    create: write.input(skillFields).output(skill),
    import: write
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
    update: write
      .input(skillFields.omit({ workspaceId: true, createdByBotId: true }).extend({ skillId: id }))
      .output(skill),
    remove: write.input(z.strictObject({ skillId: id })).output(empty),
  },
  sandbox: {
    list: read.input(workspaceId).output(z.array(sandboxComputer)),
    configure: write.input(configureSandboxComputer).output(sandboxComputer.nullable()),
    observe: read.input(z.strictObject({ approvalId: id })).output(browserFrame),
    takeover: write.input(takeoverLease).output(takeoverLeaseState),
    renew: write.input(takeoverLease).output(takeoverLeaseState),
    input: write.input(takeoverLease.extend({ input: browserInput })).output(empty),
    release: write.input(takeoverLease).output(empty),
  },
  channels: {
    list: read.input(botId).output(z.array(channelBinding)),
    providers: read.input(botId).output(z.array(channelProvider)),
    createLink: write
      .input(botId.extend({ provider: channelProvider.optional() }))
      .output(channelLink),
    unbind: write.input(z.strictObject({ bindingId: id })).output(empty),
  },
  runners: {
    list: read.input(workspaceId).output(z.array(runner)),
    register: write.input(workspaceId.extend({ name: label })).output(runnerRegistration),
    revoke: write.input(z.object({ runnerId: id })).output(empty),
  },
  projects: {
    createPromptLink: write
      .input(z.strictObject({ projectId: id, text: promptLinkText }))
      .output(promptLinkReference),
    resolvePromptLink: read
      .input(promptLinkTarget)
      .output(z.object({ projectId: id, workspaceId: id, text: prompt })),
    listPathRules: read.input(projectId).output(z.array(projectPathRule)),
    savePathRule: write.input(pathRuleInput).output(projectPathRule),
    removePathRule: write.input(projectId.extend({ ruleId: id })).output(empty),
    get: read.input(projectId).output(project),
    list: read.input(workspaceId).output(z.array(project)),
    create: write
      .input(
        workspaceId.merge(projectFields).extend({
          mergeStrategy: mergeStrategy.optional(),
          reviewerBotId: id.nullable().optional(),
          defaultModel: modelName.nullable().optional(),
          defaultApprovalMode: approvalMode.nullable().optional(),
        }),
      )
      .output(project),
    update: write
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
    list: read.input(projectId).output(z.array(binding)),
    link: runnerWrite.input(bindingLinkInput).output(binding.extend({ project })),
    unlink: runnerWrite.input(projectId).output(empty),
  },
  pushTokens: {
    register: write
      .input(
        z.object({
          platform: pushPlatform,
          token: expoPushToken,
          locale: pushLocale.optional(),
          runProgress: z.boolean().optional(),
        }),
      )
      .output(empty),
    unregister: write.input(z.object({ token: expoPushToken })).output(empty),
  },
};

export type RpcInput = import("@orpc/contract").InferContractRouterInputs<typeof contract>;
export type RpcOutput = import("@orpc/contract").InferContractRouterOutputs<typeof contract>;

export function getRpcOperation(path: string): RpcOperation | undefined {
  let value: unknown = contract;
  for (const part of path.split("/")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) return;
    value = (value as Record<string, unknown>)[part];
  }
  if (isContractProcedure(value)) return value["~orpc"].meta as RpcOperation;
}
