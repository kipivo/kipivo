import { randomUUID } from "node:crypto";
import { ORPCError, implement } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { redactSecrets, type BotFolderPort } from "@kipivo/core";
import type { BotFolder, KnowledgeHit, KnowledgeIndex } from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";
import { scanKnowledge, validateKnowledge } from "./bot-knowledge-scan.js";
import { searchTerms } from "./bot-search.js";

type Scope = { workspaceId: string; botId: string };
type Target = Scope & { projectId: string };
type Options = { storage: SqliteStorage; folders: BotFolderPort; nowIso: () => string };

export class BotKnowledgeService {
  private readonly building = new Set<string>();
  constructor(private readonly options: Options) {}
  private get store() {
    return this.options.storage.botKnowledge;
  }
  private bot(scope: Scope) {
    const bot = this.options.storage.bots.get(scope.workspaceId, scope.botId);
    if (!bot || bot.disabled) throw new ORPCError("NOT_FOUND");
    return bot;
  }
  private project(scope: Target, validate = true) {
    const folder = this.bot(scope).folders.find((p) => p.id === scope.projectId);
    if (!folder || (validate && !this.options.folders.valid(folder)))
      throw new ORPCError("FORBIDDEN");
    return folder;
  }
  list(scope: Scope) {
    return this.store.list(this.bot(scope));
  }
  clear(input: Target) {
    this.project(input, false);
    if (this.building.has(input.projectId)) throw new ORPCError("CONFLICT");
    return this.store.clear(input.projectId);
  }
  async build(input: Target) {
    const project = this.project(input);
    if (this.building.has(project.id) || this.building.size >= 2) throw new ORPCError("CONFLICT");
    this.building.add(project.id);
    try {
      const snapshot = await scanKnowledge(project).catch(() => {
        throw new ORPCError("BAD_REQUEST", { message: "BOT_SEARCH_FAILED" });
      });
      const index: KnowledgeIndex = {
        projectId: project.id,
        revision: snapshot.revision,
        indexedAt: this.options.nowIso(),
        files: new Set(snapshot.chunks.map((c) => c.path)).size,
        chunks: snapshot.chunks.length,
        truncated: snapshot.truncated,
      };
      this.options.storage.runInTransaction(() => {
        if (this.project(input).rootPath !== project.rootPath) throw new ORPCError("CONFLICT");
        this.store.replace(index, randomUUID(), snapshot.chunks);
      });
      return index;
    } finally {
      this.building.delete(project.id);
    }
  }
  async lookup(project: BotFolder, query: string, limit: number) {
    const generation = this.store.generation(project.id);
    if (!generation) return { hits: [], stale: false };
    const candidates = this.store.candidates(project.id, query, Math.min(32, limit * 3));
    if (!candidates.length) return { hits: [], stale: false };
    const fresh = await validateKnowledge(project, candidates);
    if (generation !== this.store.generation(project.id)) return { hits: [], stale: true };
    const hits: KnowledgeHit[] = fresh.slice(0, limit).map(({ path, line, revision, text }) => ({
      projectId: project.id,
      projectName: project.name,
      path,
      line,
      revision,
      excerpt: redactSecrets(text).slice(0, 640),
    }));
    return { hits, stale: fresh.length !== candidates.length };
  }
  async search(input: Scope & { query: string; projectIds?: string[] }) {
    const bot = this.bot(input);
    const ids = [...new Set(input.projectIds ?? bot.folders.map((p) => p.id))];
    const query = [input.query, ...searchTerms(input.query)].join(" ");
    const staleProjectIds: string[] = [];
    const groups: KnowledgeHit[][] = [];
    const generations = new Map<string, unknown>();
    for (const projectId of ids) {
      const project = this.project({ ...input, projectId });
      generations.set(projectId, this.store.generation(projectId));
      const result = await this.lookup(project, query, 6);
      if (result.stale) staleProjectIds.push(projectId);
      groups.push(result.hits);
    }
    // A binding may have been revoked or an index cleared during another project's I/O.
    for (const projectId of ids) {
      this.project({ ...input, projectId });
      if (this.store.generation(projectId) !== generations.get(projectId))
        throw new ORPCError("CONFLICT");
    }
    const hits: KnowledgeHit[] = [];
    for (let i = 0; i < 6; i++)
      for (const group of groups) {
        const hit = group[i];
        if (hit && hits.length < 32) hits.push(hit);
      }
    return { hits, staleProjectIds };
  }
}
export function createBotKnowledgeRouter(service: BotKnowledgeService) {
  const api = implement(coreContract.botKnowledge);
  return api.router({
    list: api.list.handler(({ input }) => service.list(input)),
    build: api.build.handler(({ input }) => service.build(input)),
    clear: api.clear.handler(({ input }) => service.clear(input)),
    search: api.search.handler(({ input }) => service.search(input)),
  });
}
