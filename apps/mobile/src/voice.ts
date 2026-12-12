const VOICE_SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*)([^\s"']{8,})/g,
];

export interface VoiceTaskDraft {
  workspaceId: string;
  projectId: string;
  sanitizedPrompt: string;
  redactedSecrets: boolean;
  requiresConfirmation: true;
  createdAt: string;
}

/**
 * Normalizes a speech-to-text transcript from Mobile dictation into a confirm-before-dispatch
 * task draft, stripping accidental spoken/pasted secrets before preview or dispatch.
 */
export function buildVoiceTaskDraft(input: {
  workspaceId: string;
  projectId: string;
  rawTranscript: string;
  nowIso?: () => string;
}): VoiceTaskDraft {
  const collapsed = input.rawTranscript.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    throw new Error("Voice transcript is empty");
  }

  let sanitized = collapsed;
  for (const pattern of VOICE_SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, (...args) => {
      if (args.length >= 4 && typeof args[1] === "string" && args[1].includes("=")) {
        return `${args[1]}[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }

  return {
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    sanitizedPrompt: sanitized,
    redactedSecrets: sanitized !== collapsed,
    requiresConfirmation: true,
    createdAt: (input.nowIso ?? (() => new Date().toISOString()))(),
  };
}
