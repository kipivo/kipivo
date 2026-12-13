import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { redactSecrets } from "@kipivo/core";
import type {
  Bot,
  BotFolder,
  BotJob,
  KnowledgeGraph,
  KnowledgeNoteInput,
  KnowledgePartner,
  KnowledgeShare,
} from "@kipivo/protocol/domain";
import type { BotStorageSlice } from "@kipivo/storage";
import { validateKnowledge } from "./bot-knowledge-scan.js";

type Scope = { workspaceId: string; botId: string };
type Target = Scope & { projectId: string };
type NoteDocument = NonNullable<KnowledgeNoteInput["document"]>;
const key = (doc: NoteDocument) => JSON.stringify([doc.path, doc.line, doc.revision]);
const eligible = (job: BotJob) => ["active", "blocked", "verifying"].includes(job.status);
const clean = (text: string) => redactSecrets(text).slice(0, 500);
const max = 64;

export class KnowledgeLinks {
  constructor(
    private readonly storage: Pick<
      BotStorageSlice,
      "botJobs" | "botKnowledge" | "bots" | "runInTransaction"
    >,
    private readonly bot: (scope: Scope) => Bot,
    private readonly index: (target: Target) => {
      project: BotFolder;
      generation: string;
      revision: string;
    },
  ) {}
  private get data() {
    return this.storage.botKnowledge.relations;
  }

  async graph(scope: Target): Promise<KnowledgeGraph> {
    const { project, generation } = this.index(scope);
    const notes = this.data.notes(project.id);
    const documents = this.data.documents(project.id);
    const refs = new Map(documents.slice(0, max).map((doc) => [key(doc), doc]));
    for (const note of notes) {
      if (
        note.document &&
        this.data.citation(project.id, note.document)?.textHash === note.document.textHash
      )
        refs.set(key(note.document), note.document);
    }
    const fresh = await validateKnowledge(project, [...refs.values()]);
    if (
      this.index(scope).generation !== generation ||
      JSON.stringify(this.data.notes(project.id)) !== JSON.stringify(notes)
    )
      throw new ORPCError("CONFLICT");
    const tasks = this.data.tasks(scope),
      lessons = this.data.lessons(scope);
    const graph: KnowledgeGraph = {
      nodes: [],
      edges: [],
      truncated: documents.length > max || tasks.length > max || lessons.length > max,
    };
    const ids = new Set<string>();
    const add = (node: KnowledgeGraph["nodes"][number], ...related: string[]) => {
      ids.add(node.id);
      graph.nodes.push(node);
      for (const to of related) if (ids.has(to)) graph.edges.push({ from: node.id, to });
    };
    add({ id: "project", kind: "project", label: clean(project.name) });
    for (const { path, line, revision } of fresh) {
      const document = { path, line, revision };
      add(
        { id: "doc:" + key(document), kind: "document", label: path + ":" + line, document },
        "project",
      );
    }
    for (const task of tasks.slice(0, max))
      add(
        { id: "task:" + task.id, kind: "task", taskId: task.id, label: task.at + " · " + task.id },
        "project",
      );
    for (const lesson of lessons.slice(0, max))
      add(
        { id: "lesson:" + lesson.id, kind: "experience", label: clean(lesson.text) },
        "project",
        "task:" + lesson.taskId,
      );
    for (const note of notes) {
      const doc = note.document ? "doc:" + key(note.document) : "";
      add(
        {
          id: "note:" + note.id,
          kind: note.kind,
          noteId: note.id,
          label: note.text,
          stale: !!doc && !ids.has(doc),
        },
        "project",
        doc,
        note.taskId ? "task:" + note.taskId : "",
      );
    }
    return graph;
  }
  async addNote(scope: Target & { note: KnowledgeNoteInput }) {
    const { project, generation } = this.index(scope);
    const { note } = scope;
    const citation = note.document && this.data.citation(project.id, note.document);
    if (note.document && (!citation || !(await validateKnowledge(project, [citation])).length))
      throw new ORPCError("CONFLICT");
    if (this.index(scope).generation !== generation || this.data.notes(project.id).length >= max)
      throw new ORPCError("CONFLICT");
    if (note.taskId && !this.data.tasks(scope).some((t) => t.id === note.taskId))
      throw new ORPCError("FORBIDDEN");
    const id = randomUUID();
    this.data.addNote({
      projectId: project.id,
      id,
      note: { ...note, text: clean(note.text) },
      document: citation,
    });
    return id;
  }
  forgetNote(scope: Target & { id: string }) {
    this.index(scope);
    return this.data.forgetNote(scope.projectId, scope.id);
  }
  private partner(job: BotJob, recipientId: string): KnowledgePartner | undefined {
    if (!eligible(job) || recipientId === job.botId) return;
    const step = job.steps.find((s) => s.botId === recipientId);
    const recipient = step && this.storage.bots.get(step.workspaceId, recipientId);
    if (!recipient || recipient.disabled) return;
    return {
      jobId: job.id,
      jobTitle: clean(job.title),
      recipientId,
      recipientName: clean(recipient.name),
    };
  }
  partners(scope: Scope) {
    const owner = this.bot(scope);
    return this.storage.botJobs
      .list(owner.workspaceId, owner.id)
      .filter(eligible)
      .flatMap((job) =>
        [...new Set(job.steps.map((s) => s.botId))].flatMap((id) => this.partner(job, id) ?? []),
      );
  }
  private visible(scope: Scope) {
    const viewer = this.bot(scope);
    return this.data.shares(viewer.id);
  }
  private resolve(grant: ReturnType<KnowledgeLinks["visible"]>[number]) {
    const { id, ownerId, workspaceId, projectId, recipientId, jobId } = grant;
    const source = { workspaceId, botId: ownerId, projectId };
    const { project, revision, generation } = this.index(source);
    const job = this.storage.botJobs.get(jobId);
    const partner =
      job &&
      job.botId === ownerId &&
      job.workspaceId === workspaceId &&
      this.partner(job, recipientId);
    if (!partner) throw new ORPCError("FORBIDDEN");
    const share: KnowledgeShare = {
      ...partner,
      id,
      ownerId,
      projectId,
      revision,
      projectName: clean(project.name),
      ownerName: clean(this.bot(source).name),
      accepted: !!grant.accepted,
    };
    return { share, source, generation };
  }
  shares(scope: Scope) {
    return this.visible(scope).flatMap((g) => {
      try {
        const { share } = this.resolve(g);
        return [share];
      } catch (error) {
        if (!(error instanceof ORPCError)) throw error;
        // Invalidated folders are not usable again without a new grant.
        if (error.code === "FORBIDDEN" || error.code === "NOT_FOUND") this.data.revoke(g.id);
        else throw error;
        return [];
      }
    });
  }
  share(scope: Target & { jobId: string; recipientId: string; revision: string }) {
    const { revision } = this.index(scope);
    if (revision !== scope.revision) throw new ORPCError("CONFLICT");
    const job = this.storage.botJobs.get(scope.jobId);
    if (
      !job ||
      job.botId !== scope.botId ||
      job.workspaceId !== scope.workspaceId ||
      !this.partner(job, scope.recipientId)
    )
      throw new ORPCError("FORBIDDEN");
    const id = randomUUID();
    return this.storage.runInTransaction(() => {
      if (
        !this.data.share({
          id,
          projectId: scope.projectId,
          jobId: scope.jobId,
          recipientId: scope.recipientId,
        })
      )
        throw new ORPCError("CONFLICT");
      return this.resolve(this.visible(scope).find((g) => g.id === id)!).share;
    });
  }
  private incoming(scope: Scope & { id: string }) {
    const grant = this.visible(scope).find(
      (g) => g.id === scope.id && scope.botId === g.recipientId,
    );
    if (!grant) throw new ORPCError("FORBIDDEN");
    return this.resolve(grant);
  }
  accept(scope: Scope & { id: string }) {
    const { share } = this.incoming(scope);
    if (!this.data.accept(share.id, scope.botId)) throw new ORPCError("CONFLICT");
    return { ...share, accepted: true };
  }
  revoke(scope: Scope & { id: string }) {
    if (!this.visible(scope).some((g) => g.id === scope.id)) throw new ORPCError("FORBIDDEN");
    return this.data.revoke(scope.id);
  }
  access(scope: Scope & { id: string }) {
    const current = this.incoming(scope);
    if (!current.share.accepted) throw new ORPCError("FORBIDDEN");
    return current;
  }
}
