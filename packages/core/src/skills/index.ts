export type SkillScope = "project" | "global" | "builtin";

export interface SkillDocument {
  name: string;
  description: string;
  scope: SkillScope;
  sourcePath: string;
  body: string;
  hasScripts: boolean;
}

export interface SkillSummary {
  name: string;
  description: string;
  scope: SkillScope;
  sourcePath: string;
}

const SCOPE_PRIORITY: Record<SkillScope, number> = {
  project: 3,
  global: 2,
  builtin: 1,
};

export function parseSkillDocument(input: {
  sourcePath: string;
  scope: SkillScope;
  rawContent: string;
  hasScripts?: boolean;
}): SkillDocument {
  const match = input.rawContent.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    throw new Error(`SKILL.md missing YAML frontmatter: ${input.sourcePath}`);
  }

  const frontmatter = match[1] ?? "";
  const body = (match[2] ?? "").trim();

  let name = "";
  let description = "";
  for (const line of frontmatter.split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const value = stripQuotes((kv[2] ?? "").trim());
    if (key === "name") name = value;
    if (key === "description") description = value;
  }

  if (!name) {
    throw new Error(`SKILL.md missing required "name" field: ${input.sourcePath}`);
  }
  if (!description) {
    throw new Error(`SKILL.md missing required "description" field: ${input.sourcePath}`);
  }

  return {
    name,
    description,
    scope: input.scope,
    sourcePath: input.sourcePath,
    body,
    hasScripts: Boolean(input.hasScripts),
  };
}

export class SkillRegistry {
  readonly #skills = new Map<string, SkillDocument>();

  register(doc: SkillDocument): void {
    const existing = this.#skills.get(doc.name);
    if (!existing || SCOPE_PRIORITY[doc.scope] >= SCOPE_PRIORITY[existing.scope]) {
      this.#skills.set(doc.name, doc);
    }
  }

  listSummaries(): SkillSummary[] {
    return [...this.#skills.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, description, scope, sourcePath }) => ({
        name,
        description,
        scope,
        sourcePath,
      }));
  }

  listAll(): SkillDocument[] {
    return [...this.#skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): SkillDocument | null {
    return this.#skills.get(name) ?? null;
  }
}

function stripQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}
