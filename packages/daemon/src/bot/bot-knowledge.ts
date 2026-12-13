import { randomUUID } from "node:crypto";
import { ORPCError, implement } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { redactSecrets, type BotFolderPort } from "@kipivo/core";
import type {
  BotFolder,
  KnowledgeHit,
  KnowledgeIndex,
  KnowledgeMode,
} from "@kipivo/protocol/domain";
import type { BotStorageSlice } from "@kipivo/storage";
import {
  folderIdentity,
  knowledgeHead,
  scanKnowledge,
  validateKnowledge,
} from "./bot-knowledge-scan.js";
import { KnowledgeLinks } from "./bot-knowledge-links.js";
import { searchTerms } from "./bot-search.js";

type Scope = { workspaceId: string; botId: string };
type Target = Scope & { projectId: string };
type Options = {
  storage: Pick<BotStorageSlice, "botJobs" | "botKnowledge" | "bots" | "runInTransaction">;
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
  readonly links: KnowledgeLinks;
  constructor(private readonly options: Options) {
    this.links = new KnowledgeLinks(
      options.storage,
      (scope) => this.bot(scope),
      (scope) => {
        if (this.closed || !this.options.active(this.options.nowMs()))
          throw new ORPCError("UNAUTHORIZED");
        const project = this.project(scope);
        const state = this.store.state(project.id);
        if (!state || this.identity(project) !== state.identity) throw new ORPCError("FORBIDDEN");
        return { project, generation: state.generation, revision: state.revision };
      },
    );
  }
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
    {
      identity,
      snapshot,
      now,
      automatic,
    }: { identity: string; snapshot: Snapshot; now: number; automatic: boolean },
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
      this.store.replace(index, { generation: randomUUID(), identity, chunks: snapshot.chunks }),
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
      return this.publish(project.id, {
        identity,
        snapshot,
        now: this.options.nowMs(),
        automatic: !!state?.nextCheckAt && state.identity === identity,
      });
    } finally {
      this.building.delete(project.id);
    }
  }
  async tick(now: number, signal?: AbortSignal) {
    if (signal?.aborted || this.closed || this.refreshing) return;
    const due = this.store.due(iso(now), 8);
    if (!due.length) return;
    this.refreshing = true;
    try {
      for (const item of due) {
        if (
          signal?.aborted ||
          this.closed ||
          !this.options.active(Math.max(now, this.options.nowMs()))
        )
          return;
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
          if (
            signal?.aborted ||
            this.closed ||
            !this.options.active(Math.max(now, this.options.nowMs()))
          )
            return;
          const pending = this.store.state(projectId);
          if (!pending?.nextCheckAt || pending.generation !== generation) continue;
          const snapshot = unchanged ? undefined : await scanKnowledge(project, state.identity);
          const at = Math.max(now, this.options.nowMs());
          if (signal?.aborted || this.closed || !this.options.active(at)) return;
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
            this.store.checked({ projectId, generation, at: iso(at), next: iso(at + interval) });
          } else {
            this.publish(projectId, {
              identity: state.identity,
              snapshot,
              now: at,
              automatic: true,
            });
          }
        } catch {
          if (!signal?.aborted && !this.closed && this.store.state(projectId)?.nextCheckAt)
            this.store.pause(projectId, generation, reason);
        } finally {
          this.building.delete(projectId);
        }
      }
    } finally {
      this.refreshing = false;
    }
  }
  async lookup(
    project: BotFolder,
    { query, limit, mode = "hybrid" }: { query: string; limit: number; mode?: KnowledgeMode },
  ) {
    const state = this.store.state(project.id);
    if (!state) return { hits: [], stale: false };
    if (this.identity(project) !== state.identity) return { hits: [], stale: true };
    const candidates = this.store.candidates(project.id, {
      query,
      limit: Math.min(32, limit * 3),
      mode,
    });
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
  async sharedSearch(input: Scope & { id: string; query: string; mode?: KnowledgeMode }) {
    const { source, generation, share } = this.links.access(input);
    const result = await this.search({
      ...source,
      projectIds: [source.projectId],
      query: input.query,
      mode: input.mode,
    });
    if (this.links.access(input).generation !== generation) throw new ORPCError("CONFLICT");
    return {
      ...result,
      hits: result.hits.map((hit) => ({ ...hit, projectName: share.projectName })),
    };
  }
  async search(input: Scope & { query: string; projectIds?: string[]; mode?: KnowledgeMode }) {
    const bot = this.bot(input);
    const ids = [...new Set(input.projectIds ?? bot.folders.map((p) => p.id))];
    const query =
      input.mode === "keyword" || input.mode === "semantic"
        ? input.query
        : [input.query, ...searchTerms(input.query)].join(" ");
    const staleProjectIds: string[] = [];
    const groups: KnowledgeHit[][] = [];
    const generations = new Map<string, unknown>();
    for (const projectId of ids) {
      const project = this.project({ ...input, projectId });
      generations.set(projectId, this.store.generation(projectId));
      const result = await this.lookup(project, { query, limit: 6, mode: input.mode });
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
    graph: api.graph.handler(({ input }) => service.links.graph(input)),
    addNote: api.addNote.handler(({ input }) => service.links.addNote(input)),
    forgetNote: api.forgetNote.handler(({ input }) => service.links.forgetNote(input)),
    partners: api.partners.handler(({ input }) => service.links.partners(input)),
    shares: api.shares.handler(({ input }) => service.links.shares(input)),
    share: api.share.handler(({ input }) => service.links.share(input)),
    accept: api.accept.handler(({ input }) => service.links.accept(input)),
    revoke: api.revoke.handler(({ input }) => service.links.revoke(input)),
    sharedSearch: api.sharedSearch.handler(({ input }) => service.sharedSearch(input)),
    search: api.search.handler(({ input }) => service.search(input)),
  });
}
