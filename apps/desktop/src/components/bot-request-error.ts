const requestErrors = {
  BOT_CHAT_STOPPED: "studio.stopped",
  BOT_DISABLED: "library.blocked",
  THREAD_ARCHIVED: "bot.stale",
  BOT_REQUEST_CONFLICT: "bot.stale",
  PROJECT_NOT_FOUND: "bot.stale",
  BOT_REMOTE_CONFIRMATION_REQUIRED: "bot.stale",
  BOT_SEARCH_FAILED: "bot.searchFailed",
  BOT_BUDGET: "studio.blocked",
  BOT_ROUTE_STALE: "studio.error",
  BOT_ATTACHMENT: "studio.badFile",
  BOT_STUDIO_STALE: "studio.error",
  BOT_REPEAT_STALE: "bot.stale",
  BOT_SKILLS_STALE: "learning.staleSkills",
  BOT_LESSON_UNAVAILABLE: "learning.stale",
  BOT_LESSON_STALE: "learning.stale",
  BOT_LESSON_SENSITIVE: "learning.sensitive",
  BOT_MEMORY_DUPLICATE: "library.unchanged",
  BOT_MEMORY_CONFLICT: "library.keyInUse",
  BOT_SKILL_NOT_FOUND: "bot.skillMissing",
  BOT_FOLDER_OVERLAP: "bot.overlap",
  BOT_FOLDER_INVALID: "bot.invalidFolder",
  BOT_FOLDER_LIMIT: "bot.limit",
  BOT_GIT_ROOT_REQUIRED: "bot.gitRoot",
  BOT_FOLDER_READ_ONLY: "bot.readOnly",
  BOT_BUSY: "bot.busy",
  HOST_OFFLINE: "bot.hostOffline",
  BOT_PROFILE_NOT_FOUND: "bot.configureModel",
  BOT_MODEL_CHANGED: "studio.reselect",
  BOT_ROUTE_CONFLICT: "studio.reselect",
  BOT_MODEL_BUSY: "bot.modelBusy",
  BOT_MODEL_TIMEOUT: "bot.modelTimeout",
  BOT_MODEL_AUTH: "bot.modelAuth",
  BOT_MODEL_QUOTA: "bot.modelQuota",
  BOT_MODEL_FAILED: "bot.modelFailed",
  BOT_KEY_REQUIRED: "bot.configureModel",
} as const;

export function botRequestError(cause: unknown) {
  return cause instanceof Error && Object.hasOwn(requestErrors, cause.message)
    ? requestErrors[cause.message as keyof typeof requestErrors]
    : undefined;
}
