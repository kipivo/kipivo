import { createGoalSnapshot, renderGoalDelta, renderGoalFullSnapshot } from "./goal-delta.js";
import { truncateMemoryText } from "./memory.js";
import {
  combineReminderAndUserInput,
  contentDigest,
  escapeUntrustedReminderTags,
} from "./reminder.js";
import { buildRestoredHistory } from "./transcript.js";
import type {
  CompiledConversationContext,
  ContextBaseline,
  ContextSkillEntry,
  ContextUserIdentity,
  ConversationContextInput,
} from "./types.js";

const PROGRESS_REMINDER_THRESHOLD_MS = 6 * 60 * 60_000;

function formatUserIdentity(identity: ContextUserIdentity | undefined): string {
  if (!identity) return "";
  const parts: string[] = [];
  if (identity.displayName) parts.push(`Name: ${identity.displayName}`);
  if (identity.handle) parts.push(`Handle: ${identity.handle}`);
  if (identity.email) parts.push(`Email: ${identity.email}`);
  return parts.length > 0 ? `[Host Account Identity]\n${parts.join(" | ")}` : "";
}

function formatSkillCatalog(skills: readonly ContextSkillEntry[]): string {
  if (skills.length === 0) return "";
  const lines = [
    "[Available Skills Catalog]",
    "Read the target SKILL.md from its sourcePath before executing a skill; do not rely on memory.",
  ];
  for (const skill of skills) {
    lines.push(
      `- ${skill.name} (${skill.scope}) — ${skill.description} [path: ${skill.sourcePath}, digest: ${skill.contentDigest.slice(0, 12)}]`,
    );
  }
  return lines.join("\n");
}

function computeSkillCatalogDigest(skills: readonly ContextSkillEntry[]): string {
  const canonical = [...skills]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((s) => `${s.name}|${s.scope}|${s.sourcePath}|${s.contentDigest}`)
    .join("\n");
  return contentDigest(canonical);
}

function shouldInjectProgressFallbackReminder(
  input: ConversationContextInput,
  nowMs: number,
): boolean {
  if (input.purpose !== "goal" || !input.goalContext) return false;
  if (input.baseline !== null || input.isRunningSteer) return false;

  const progress = input.goalContext.progress;
  const latestProgressMs =
    progress.length > 0
      ? Math.max(...progress.map((p) => Date.parse(p.recordedAt)).filter(Number.isFinite))
      : Date.parse(input.goalContext.goal.createdAt);

  if (!Number.isFinite(latestProgressMs)) return false;
  return nowMs - latestProgressMs >= PROGRESS_REMINDER_THRESHOLD_MS;
}

/**
 * Compiles both `instruction` (for new/restarted/compacted native sessions) and
 * `continuation` (minimal host delta for live native sessions) from a caller-owned snapshot.
 * Pure & deterministic: never reads disk or queries databases.
 */
export function compileConversationContext(
  input: ConversationContextInput,
): CompiledConversationContext {
  const tStart = performance.now();
  const nowMs = input.nowMs ?? Date.now();

  const userIdentityText = formatUserIdentity(input.userIdentity);
  const userMdText = input.memory.userMd ? truncateMemoryText(input.memory.userMd) : "";
  const agentMdText =
    input.purpose === "main" && input.memory.agentMd
      ? truncateMemoryText(input.memory.agentMd)
      : "";
  const memoryMdText = input.memory.memoryMd ? truncateMemoryText(input.memory.memoryMd) : "";
  const skillsText = formatSkillCatalog(input.skills);

  const userIdentityDigest = contentDigest(userIdentityText);
  const userMemoryDigest = contentDigest(userMdText);
  const agentMemoryDigest = contentDigest(agentMdText);
  const projectMemoryDigest = contentDigest(memoryMdText);
  const skillCatalogDigest = computeSkillCatalogDigest(input.skills);

  const tMemDone = performance.now();

  const goalSnapshot = input.goalContext ? createGoalSnapshot(input.goalContext) : null;
  const progressReminderDue = shouldInjectProgressFallbackReminder(input, nowMs);

  const nextBaseline: ContextBaseline = {
    assistantName: input.assistantName,
    userIdentityDigest,
    userMemoryDigest,
    agentMemoryDigest,
    projectMemoryDigest,
    skillCatalogDigest,
    goalSnapshot,
    lastProgressReminderAt: progressReminderDue
      ? new Date(nowMs).toISOString()
      : (input.baseline?.lastProgressReminderAt ?? null),
  };

  // --- 1. Build Full Instruction (used on new native session, compaction, or restart) ---
  const instructionBlocks: string[] = [
    `[Session Metadata]\nConversation: ${input.conversationId} | Purpose: ${input.purpose} | Assistant: ${input.assistantName}\nWorkspace: ${input.workspaceDir}`,
  ];
  if (userIdentityText) instructionBlocks.push(userIdentityText);
  if (agentMdText) instructionBlocks.push(`[AGENT.md]\n${agentMdText}`);
  if (userMdText) instructionBlocks.push(`[USER.md]\n${userMdText}`);
  if (memoryMdText) instructionBlocks.push(`[MEMORY.md]\n${memoryMdText}`);
  if (skillsText) instructionBlocks.push(skillsText);

  if (input.purpose === "main" && input.activeGoalsSummary && input.activeGoalsSummary.length > 0) {
    const goalLines = [
      "[Active Goals Overview]",
      ...input.activeGoalsSummary.map((g) => `- [${g.goalId}] ${g.title}: ${g.shortDescription}`),
    ];
    instructionBlocks.push(goalLines.join("\n"));
  }

  if (goalSnapshot) {
    instructionBlocks.push(renderGoalFullSnapshot(goalSnapshot, nowMs));
  }
  if (progressReminderDue) {
    instructionBlocks.push(
      "[Goal Progress Check]\nMore than 6 hours have elapsed since the last recorded progress entry for this Goal. Evaluate whether a concise progress update is warranted.",
    );
  }

  const tGoalDone = performance.now();

  const restored = buildRestoredHistory(input.historyRuns ?? []);
  if (restored.text) {
    instructionBlocks.push(restored.text);
  }

  const tHistDone = performance.now();

  // Incoming untrusted/external materials go INSIDE <system-reminder> with reserved tags escaped.
  const incomingBlocks = (input.incomingMaterials ?? []).map(
    (mat) =>
      `[Incoming Material: ${escapeUntrustedReminderTags(mat.sourceLabel)}]\n${escapeUntrustedReminderTags(mat.body)}`,
  );

  // --- 2. Build Minimal Continuation (used on active live native session) ---
  const deltaBlocks: string[] = [];

  if (!input.baseline) {
    // Missing baseline (e.g., after compaction or failed turn): emit current non-history snapshot.
    if (userIdentityText) deltaBlocks.push(userIdentityText);
    if (userMdText) deltaBlocks.push(`[Current USER.md]\n${userMdText}`);
    if (input.purpose === "main" && input.memory.agentMdPath) {
      deltaBlocks.push(`[Memory File Reference]\nAGENT.md path: ${input.memory.agentMdPath}`);
    }
    if (input.memory.memoryMdPath) {
      deltaBlocks.push(`[Memory File Reference]\nMEMORY.md path: ${input.memory.memoryMdPath}`);
    }
    if (skillsText) deltaBlocks.push(skillsText);
    if (goalSnapshot) deltaBlocks.push(renderGoalFullSnapshot(goalSnapshot, nowMs));
    if (progressReminderDue) {
      deltaBlocks.push(
        "[Goal Progress Check]\nMore than 6 hours have elapsed since the last recorded progress entry for this Goal. Evaluate whether a concise progress update is warranted.",
      );
    }
  } else {
    const base = input.baseline;
    if (base.assistantName !== input.assistantName) {
      deltaBlocks.push(
        `[Assistant Renamed]\nCurrent assistant name is now: ${input.assistantName}`,
      );
    }
    if (base.userIdentityDigest !== userIdentityDigest) {
      deltaBlocks.push(userIdentityText || "[Host Account Identity Cleared]");
    }
    if (base.userMemoryDigest !== userMemoryDigest) {
      deltaBlocks.push(userMdText ? `[Updated USER.md]\n${userMdText}` : "[USER.md Cleared]");
    }
    if (input.purpose === "main" && base.agentMemoryDigest !== agentMemoryDigest) {
      deltaBlocks.push(
        input.memory.agentMdPath
          ? `[Memory File Updated]\nAGENT.md changed on disk (${input.memory.agentMdPath}). Re-read when convenient.`
          : agentMdText
            ? `[Updated AGENT.md]\n${agentMdText}`
            : "[AGENT.md Cleared]",
      );
    }
    if (base.projectMemoryDigest !== projectMemoryDigest) {
      deltaBlocks.push(
        input.memory.memoryMdPath
          ? `[Memory File Updated]\nMEMORY.md changed on disk (${input.memory.memoryMdPath}). Re-read before relying on stale project notes.`
          : memoryMdText
            ? `[Updated MEMORY.md]\n${memoryMdText}`
            : "[MEMORY.md Cleared]",
      );
    }
    if (base.skillCatalogDigest !== skillCatalogDigest) {
      deltaBlocks.push(
        skillsText
          ? `[Skill Catalog Updated]\n${skillsText}`
          : "[Skill Catalog Cleared]\nNo skills are currently enabled.",
      );
    }
    if (goalSnapshot && base.goalSnapshot) {
      const delta = renderGoalDelta(base.goalSnapshot, goalSnapshot);
      if (delta) deltaBlocks.push(delta);
    } else if (goalSnapshot && !base.goalSnapshot) {
      deltaBlocks.push(renderGoalFullSnapshot(goalSnapshot, nowMs));
    }
  }

  if (input.isRunningSteer && !input.steeringNoticeSent) {
    deltaBlocks.push(
      "[Running Turn Steer]\nThis message is an incremental steer appended to the active run. Integrate it with the ongoing task without restarting completed steps.",
    );
  }

  const allInstructionReminders = [...instructionBlocks, ...incomingBlocks];
  const allContinuationReminders = [...deltaBlocks, ...incomingBlocks];

  const instruction = combineReminderAndUserInput(allInstructionReminders, input.userMessage);
  const continuation = combineReminderAndUserInput(allContinuationReminders, input.userMessage);
  const tEnd = performance.now();

  return {
    instruction,
    continuation,
    nextBaseline,
    hasHostDelta: allContinuationReminders.length > 0,
    // Structural key only: Goal/memory/identity changes never force native session replacement.
    continuationKey: `${input.purpose}:${input.conversationId}:${input.workspaceDir}`,
    timingsMs: {
      total: Number((tEnd - tStart).toFixed(2)),
      memoryDiff: Number((tMemDone - tStart).toFixed(2)),
      goalDiff: Number((tGoalDone - tMemDone).toFixed(2)),
      historyRestore: Number((tHistDone - tGoalDone).toFixed(2)),
      assembly: Number((tEnd - tHistDone).toFixed(2)),
    },
  };
}
