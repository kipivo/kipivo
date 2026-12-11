import { z } from "zod";

export const MEMORY_FILE_NAMES = {
  agent: "AGENT.md",
  user: "USER.md",
  project: "MEMORY.md",
} as const;

export type MemoryFileKind = keyof typeof MEMORY_FILE_NAMES;

/** Maximum characters injected from each memory document to prevent prompt bloat. */
export const MEMORY_MAX_CHARS = 8_000;

const COMM_LANGUAGE_PREFIX = "Communication-Language: ";

export const MemoryEntrySchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1),
  value: z.string().min(1),
  sourceRef: z.string().min(1),
  recordedAt: z.string().min(1),
  conflict: z.boolean().default(false),
  conflictingValues: z.array(z.string()).default([]),
});
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

/**
 * Pure conflict-aware memory ledger (Kipivo 3-layer memory invariant):
 * - Every long-term memory entry carries a traceable sourceRef (run/event/user).
 * - Conflicting claims for the same key NEVER silently overwrite prior truth;
 *   instead they mark `[CONFLICT]` and preserve both values with provenance until resolved.
 */
export class ConflictAwareMemoryStore {
  readonly #entries = new Map<string, MemoryEntry>();

  constructor(initialEntries: readonly MemoryEntry[] = []) {
    for (const entry of initialEntries) {
      const parsed = MemoryEntrySchema.parse(entry);
      this.#entries.set(parsed.key, parsed);
    }
  }

  record(input: {
    id: string;
    key: string;
    value: string;
    sourceRef: string;
    recordedAt: string;
  }): MemoryEntry {
    const existing = this.#entries.get(input.key);
    if (!existing) {
      const created: MemoryEntry = {
        id: input.id,
        key: input.key,
        value: input.value,
        sourceRef: input.sourceRef,
        recordedAt: input.recordedAt,
        conflict: false,
        conflictingValues: [],
      };
      this.#entries.set(input.key, created);
      return created;
    }

    if (existing.value === input.value) {
      return existing;
    }

    // Never silently overwrite: preserve original truth and record [CONFLICT] with provenance.
    const conflictNote = `${input.value} (source=${input.sourceRef}, at=${input.recordedAt})`;
    const updated: MemoryEntry = {
      ...existing,
      conflict: true,
      conflictingValues: existing.conflictingValues.includes(conflictNote)
        ? existing.conflictingValues
        : [...existing.conflictingValues, conflictNote],
    };
    this.#entries.set(input.key, updated);
    return updated;
  }

  resolveConflict(input: {
    key: string;
    chosenValue: string;
    sourceRef: string;
    resolvedAt: string;
  }): MemoryEntry | null {
    const existing = this.#entries.get(input.key);
    if (!existing) return null;
    const resolved: MemoryEntry = {
      ...existing,
      value: input.chosenValue,
      sourceRef: input.sourceRef,
      recordedAt: input.resolvedAt,
      conflict: false,
      conflictingValues: [],
    };
    this.#entries.set(input.key, resolved);
    return resolved;
  }

  list(): MemoryEntry[] {
    return [...this.#entries.values()];
  }

  get(key: string): MemoryEntry | null {
    return this.#entries.get(key) ?? null;
  }

  renderMarkdown(maxChars = MEMORY_MAX_CHARS): string {
    if (this.#entries.size === 0) return "";
    const lines = ["# Workspace Memory", ""];
    for (const entry of this.#entries.values()) {
      const prefix = entry.conflict ? "[CONFLICT] " : "";
      lines.push(
        `- **${prefix}${entry.key}**: ${entry.value} _(source: ${entry.sourceRef}, at: ${entry.recordedAt})_`,
      );
      for (const alt of entry.conflictingValues) {
        lines.push(`  - Conflicting claim: ${alt}`);
      }
    }
    return truncateMemoryText(lines.join("\n"), maxChars);
  }
}

export function truncateMemoryText(text: string, maxChars = MEMORY_MAX_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 32))}\n...[truncated to ${maxChars} chars]`;
}

export function readCommunicationLanguageFromUserMd(userMd: string): string | null {
  for (const line of userMd.split("\n")) {
    if (line.startsWith(COMM_LANGUAGE_PREFIX)) {
      const value = line.slice(COMM_LANGUAGE_PREFIX.length).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

/**
 * Updates or removes the dedicated Communication-Language line in USER.md while
 * preserving all user-authored lines and system memory sections.
 */
export function setCommunicationLanguageInUserMd(userMd: string, language: string | null): string {
  const lines = userMd.split("\n").filter((line) => !line.startsWith(COMM_LANGUAGE_PREFIX));
  const cleaned = lines.join("\n").trim();
  if (!language || !language.trim()) {
    return cleaned ? `${cleaned}\n` : "";
  }
  const langLine = `${COMM_LANGUAGE_PREFIX}${language.trim()}`;
  return cleaned ? `${langLine}\n\n${cleaned}\n` : `${langLine}\n`;
}
