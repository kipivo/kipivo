const OPEN_REMINDER_RE = /<system-reminder>/gi;
const CLOSE_REMINDER_RE = /<\/system-reminder>/gi;

/**
 * Escapes reserved <system-reminder> tags inside untrusted source materials
 * so injected content cannot close or forge host-generated system reminders.
 */
export function escapeUntrustedReminderTags(text: string): string {
  return text
    .replace(OPEN_REMINDER_RE, "&lt;system-reminder&gt;")
    .replace(CLOSE_REMINDER_RE, "&lt;/system-reminder&gt;");
}

/**
 * Wraps one or more host context blocks in a single <system-reminder> envelope,
 * keeping user-authored input verbatim outside the reminder block.
 */
export function buildHostReminder(blocks: readonly string[]): string {
  const nonEmpty = blocks.map((b) => b.trim()).filter((b) => b.length > 0);
  if (nonEmpty.length === 0) return "";
  return `<system-reminder>\n${nonEmpty.join("\n\n---\n\n")}\n</system-reminder>`;
}

export function combineReminderAndUserInput(
  reminderBlocks: readonly string[],
  userMessage?: string,
): string {
  const reminder = buildHostReminder(reminderBlocks);
  const literalUser = userMessage ?? "";
  if (!reminder) return literalUser;
  if (!literalUser) return reminder;
  return `${reminder}\n\n${literalUser}`;
}

/**
 * Lightweight FNV-1a 64-bit hex digest for fast, runtime-agnostic snapshot diffing.
 */
export function contentDigest(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}
