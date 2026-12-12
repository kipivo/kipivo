import { randomUUID } from "node:crypto";
import { ORPCError, implement } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { redactSecrets, type BotFolderPort } from "@kipivo/core";
import type { BotFolder, KnowledgeHit, KnowledgeIndex } from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";
import {
  folderIdentity,
  knowledgeHead,
  scanKnowledge,
  validateKnowledge,
} from "./bot-knowledge-scan.js";
import { searchTerms } from "./bot-search.js";

type Scope = { workspaceId: string; botId: string };
type Target = Scope & { projectId: string };
type Options = {
  storage: SqliteStorage;
  folders: BotFolderPort;
  nowMs: () => number;
  active: (now: number) => boolean;
};

const interval = 5 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
type Snapshot = Awaited<ReturnType<typeof scanKnowledge>>;
export class BotKnowledgeService {
  private closed = false;
  private refreshing = false;
  close() {
    this.closed = true;
  }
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
  private identity(project: BotFolder) {
    try {
      return folderIdentity(project);
    } catch {
      throw new ORPCError("FORBIDDEN");
    }
  }
  autoRefresh(input: Target & { enabled: boolean }) {
    const project = this.project(input, input.enabled);
    const state = this.store.state(project.id);
    if (!state) throw new ORPCError("PRECONDITION_FAILED");
    const now = this.options.nowMs();
    if (input.enabled) {
      if (!this.options.active(now)) throw new ORPCError("UNAUTHORIZED");
      if (this.identity(project) !== state.identity || this.building.has(project.id))
        throw new ORPCError("CONFLICT");
    }
    // Invalidate work already in flight, including a disable then re-enable.
    this.store.configure(project.id, randomUUID(), input.enabled ? iso(now + interval) : null);
    return this.list(input).find((i) => i.projectId === project.id)!;
  }
  private publish(
    projectId: string,
    identity: string,
    snapshot: Snapshot,
    now: number,
    automatic: boolean,
  ) {
    const index: KnowledgeIndex = {
      projectId,
      revision: snapshot.revision,
      indexedAt: iso(now),
      checkedAt: iso(now),
      files: new Set(snapshot.chunks.map((c) => c.path)).size,
      chunks: snapshot.chunks.length,
      truncated: snapshot.truncated,
      nextCheckAt: automatic ? iso(now + interval) : null,
      pausedReason: null,
    };
    this.options.storage.runInTransaction(() =>
      this.store.replace(index, randomUUID(), identity, snapshot.chunks),
    );
    return index;
  }
  async build(input: Target) {
    const project = this.project(input);
    if (this.building.has(project.id) || this.building.size >= 2) throw new ORPCError("CONFLICT");
    const identity = this.identity(project);
    this.building.add(project.id);
    try {
      const snapshot = await scanKnowledge(project, identity).catch(() => {
        throw new ORPCError("BAD_REQUEST", { message: "BOT_SEARCH_FAILED" });
      });
      if (this.closed || this.identity(this.project(input)) !== identity)
        throw new ORPCError("CONFLICT");
      const state = this.store.state(project.id);
      return this.publish(
        project.id,
        identity,
        snapshot,
        this.options.nowMs(),
        !!state?.nextCheckAt && state.identity === identity,
      );
    } finally {
      this.building.delete(project.id);
    }
  }
  async tick(now: number) {
    if (this.closed || this.refreshing) return;
    const due = this.store.due(iso(now), 8);
    if (!due.length) return;
    this.refreshing = true;
    try {
      for (const item of due) {
        if (this.closed || !this.options.active(Math.max(now, this.options.nowMs()))) return;
        const { projectId, generation } = item;
        const state = this.store.state(projectId);
        if (
          !state?.nextCheckAt ||
          state.generation !== generation ||
          this.building.has(projectId) ||
          this.building.size >= 2
        )
          continue;
        this.building.add(projectId);
        let reason: NonNullable<KnowledgeIndex["pausedReason"]> = "folder_changed";
        try {
          const project = this.project(item);
          if (this.identity(project) !== state.identity) throw new Error("BOT_FOLDER_INVALID");
          reason = "scan_failed";
          const unchanged =
            project.kind === "git" &&
            (await knowledgeHead(project, state.identity)) === state.revision;
          if (this.closed || !this.options.active(Math.max(now, this.options.nowMs()))) return;
          const pending = this.store.state(projectId);
          if (!pending?.nextCheckAt || pending.generation !== generation) continue;
          const snapshot = unchanged ? undefined : await scanKnowledge(project, state.identity);
          const at = Math.max(now, this.options.nowMs());
          if (this.closed || !this.options.active(at)) return;
          const current = this.store.state(projectId);
          if (!current?.nextCheckAt || current.generation !== generation) continue;
          reason = "folder_changed";
          if (this.identity(this.project(item)) !== state.identity)
            throw new Error("BOT_FOLDER_INVALID");
          reason = "scan_failed";
          if (
            !snapshot ||
            (snapshot.revision === state.revision && snapshot.truncated === !!state.truncated)
          ) {
            this.store.checked(projectId, generation, iso(at), iso(at + interval));
          } else {
            this.publish(projectId, state.identity, snapshot, at, true);
          }
        } catch {
          if (!this.closed && this.store.state(projectId)?.nextCheckAt)
            this.store.pause(projectId, generation, reason);
        } finally {
          this.building.delete(projectId);
        }
      }
    } finally {
      this.refreshing = false;
    }
  }
  async lookup(project: BotFolder, query: string, limit: number) {
    const state = this.store.state(project.id);
    if (!state) return { hits: [], stale: false };
    if (this.identity(project) !== state.identity) return { hits: [], stale: true };
    const candidates = this.store.candidates(project.id, query, Math.min(32, limit * 3));
    if (!candidates.length) return { hits: [], stale: false };
    const fresh = await validateKnowledge(project, candidates);
    if (
      state.generation !== this.store.generation(project.id) ||
      this.identity(project) !== state.identity
    )
      return { hits: [], stale: true };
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
    autoRefresh: api.autoRefresh.handler(({ input }) => service.autoRefresh(input)),
    build: api.build.handler(({ input }) => service.build(input)),
    clear: api.clear.handler(({ input }) => service.clear(input)),
    search: api.search.handler(({ input }) => service.search(input)),
  });
}
