import { ORPCError } from "@orpc/server";

// Both desktop chat surfaces expose only known domain errors, never provider responses.
export async function withBotErrors<T>(next: () => Promise<T>): Promise<T> {
  try {
    return await next();
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (["BOT_NOT_FOUND", "PROJECT_NOT_FOUND", "THREAD_NOT_FOUND", "TURN_NOT_FOUND"].includes(code))
      throw new ORPCError("NOT_FOUND", { message: code });
    if (code === "BOT_BUSY" || code === "BOT_REQUEST_CONFLICT")
      throw new ORPCError("CONFLICT", { message: code });
    if (
      [
        "BOT_CHAT_STOPPED",
        "BOT_DISABLED",
        "THREAD_ARCHIVED",
        "BOT_SOURCE_CHANGED",
        "BOT_PROFILE_NOT_FOUND",
        "BOT_KEY_REQUIRED",
        "BOT_FOLDER_INVALID",
        "BOT_FOLDER_OVERLAP",
        "BOT_FOLDER_READ_ONLY",
        "BOT_FOLDER_LIMIT",
        "BOT_FOLDER_REQUIRED",
        "BOT_REMOTE_CONFIRMATION_REQUIRED",
        "BOT_SKILL_NOT_FOUND",
        "BOT_SKILLS_STALE",
        "UNAUTHORIZED_SCOPE",
        "BOT_GIT_ROOT_REQUIRED",
        "BOT_SEARCH_FAILED",
        "BOT_MODEL_ENDPOINT",
        "BOT_MODEL_FAILED",
        "BOT_ROUTE_CONFLICT",
        "BOT_MODEL_CHANGED",
        "BOT_MODEL_BUSY",
        "BOT_MODEL_AUTH",
        "BOT_MODEL_TIMEOUT",
        "BOT_MODEL_QUOTA",
        "BOT_BUDGET",
        "BOT_ROUTE_STALE",
        "BOT_ATTACHMENT",
        "HOST_OFFLINE",
      ].includes(code)
    )
      throw new ORPCError("BAD_REQUEST", { message: code });
    throw error;
  }
}
