import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeNoteInput } from "@kipivo/protocol/domain";

export const BOT_KNOWLEDGE_RELATIONS_SQL = `
CREATE TABLE IF NOT EXISTS bot_knowledge_notes(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES bot_knowledge(project_id) ON DELETE CASCADE,
 task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('decision','experience')), text TEXT NOT NULL,
 document TEXT CHECK(document IS NULL OR json_valid(document))
);
CREATE INDEX IF NOT EXISTS bot_knowledge_notes_project ON bot_knowledge_notes(project_id);
CREATE TABLE IF NOT EXISTS bot_knowledge_shares(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES bot_knowledge(project_id) ON DELETE CASCADE,
 job_id TEXT NOT NULL REFERENCES bot_jobs(id) ON DELETE CASCADE,
 recipient_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
 accepted INTEGER NOT NULL DEFAULT 0, UNIQUE(project_id,job_id,recipient_id)
);
CREATE INDEX IF NOT EXISTS bot_knowledge_recipient ON bot_knowledge_shares(recipient_id);
CREATE TRIGGER IF NOT EXISTS bot_knowledge_revision AFTER UPDATE OF revision,folder_identity ON bot_knowledge
 WHEN old.revision<>new.revision OR old.folder_identity<>new.folder_identity BEGIN
 DELETE FROM bot_knowledge_shares WHERE project_id=new.project_id;
 DELETE FROM bot_knowledge_notes WHERE project_id=new.project_id AND old.folder_identity<>new.folder_identity;
END;
CREATE TRIGGER IF NOT EXISTS bot_knowledge_job AFTER UPDATE OF body ON bot_jobs BEGIN
 DELETE FROM bot_knowledge_shares WHERE job_id=new.id AND (
  new.status NOT IN ('active','blocked','verifying') OR NOT EXISTS (
   SELECT 1 FROM json_each(new.body,'$.steps') s JOIN bots b
   ON b.id=json_extract(s.value,'$.botId') AND b.workspace_id=json_extract(s.value,'$.workspaceId')
   WHERE b.id=bot_knowledge_shares.recipient_id));
END;
CREATE TRIGGER IF NOT EXISTS bot_knowledge_disabled AFTER INSERT ON bot_disabled BEGIN
 DELETE FROM bot_knowledge_shares WHERE recipient_id=new.bot_id OR
 project_id IN (SELECT project_id FROM bot_folders WHERE bot_id=new.bot_id);
END;
`;
type Document = NonNullable<KnowledgeNoteInput["document"]>;
type Citation = Document & { textHash: string };
type Grant = {
  id: string;
  projectId: string;
  jobId: string;
  recipientId: string;
  ownerId: string;
  workspaceId: string;
  accepted: number;
};
type Scope = { workspaceId: string; botId: string; projectId: string };

export class KnowledgeRelations {
  constructor(private readonly db: DatabaseSync) {}
  documents(projectId: string) {
    return this.db
      .prepare(`SELECT path,line,revision,text_hash AS textHash FROM bot_knowledge_chunks
    WHERE project_id=:projectId AND id IN (SELECT MIN(id) FROM bot_knowledge_chunks WHERE project_id=:projectId GROUP BY path)
    ORDER BY path`)
      .all({ projectId }) as Citation[];
  }
  citation(projectId: string, doc: Document) {
    return this.db
      .prepare(`SELECT path,line,revision,text_hash AS textHash FROM bot_knowledge_chunks
    WHERE project_id=:projectId AND path=:path AND line=:line AND revision=:revision`)
      .get({ projectId, path: doc.path, line: doc.line, revision: doc.revision }) as
      | Citation
      | undefined;
  }
  tasks(scope: Scope) {
    return this.db
      .prepare(`SELECT t.id,t.created_at AS at FROM tasks t WHERE t.workspace_id=:workspaceId AND t.project_id=:projectId
   AND EXISTS(SELECT 1 FROM bot_turns b JOIN runs r ON r.id=b.run_id AND r.workspace_id=b.workspace_id
   WHERE b.workspace_id=t.workspace_id AND b.bot_id=:botId AND r.project_id=t.project_id AND r.task_id=t.id)
   ORDER BY t.id IN (SELECT task_id FROM bot_knowledge_notes WHERE project_id=t.project_id AND task_id IS NOT NULL) DESC,
   t.created_at DESC, t.id LIMIT 65`)
      .all({ workspaceId: scope.workspaceId, projectId: scope.projectId, botId: scope.botId }) as {
      id: string;
      at: string;
    }[];
  }
  lessons(scope: Scope) {
    return this.db
      .prepare(`SELECT m.id,m.text,r.task_id AS taskId FROM bot_memories m
   JOIN runs r ON r.id=m.source_run_id AND r.workspace_id=m.workspace_id AND r.project_id=m.project_id
   WHERE m.workspace_id=:workspaceId AND m.bot_id=:botId AND m.project_id=:projectId ORDER BY m.updated_at DESC,m.id LIMIT 65`)
      .all({ workspaceId: scope.workspaceId, botId: scope.botId, projectId: scope.projectId }) as {
      id: string;
      text: string;
      taskId: string;
    }[];
  }
  notes(projectId: string) {
    return this.db
      .prepare(
        "SELECT id,kind,text,task_id AS taskId,document FROM bot_knowledge_notes WHERE project_id=? ORDER BY rowid DESC",
      )
      .all(projectId)
      .map((row) => ({
        id: String(row.id),
        text: String(row.text),
        kind: row.kind as KnowledgeNoteInput["kind"],
        taskId: row.taskId as string | null,
        document: row.document ? (JSON.parse(String(row.document)) as Citation) : null,
      }));
  }
  addNote({
    projectId,
    id,
    note,
    document,
  }: {
    projectId: string;
    id: string;
    note: KnowledgeNoteInput;
    document: Citation | undefined;
  }) {
    this.db
      .prepare(
        "INSERT INTO bot_knowledge_notes(id,project_id,task_id,kind,text,document) VALUES(:id,:projectId,:taskId,:kind,:text,:document)",
      )
      .run({
        id,
        projectId,
        taskId: note.taskId ?? null,
        kind: note.kind,
        text: note.text,
        document: document ? JSON.stringify(document) : null,
      });
  }
  forgetNote(projectId: string, id: string) {
    return !!this.db
      .prepare("DELETE FROM bot_knowledge_notes WHERE project_id=:projectId AND id=:id")
      .run({ projectId, id }).changes;
  }
  shares(botId: string) {
    return this.db
      .prepare(`SELECT g.id,g.job_id AS jobId,g.recipient_id AS recipientId,g.project_id AS projectId,
   f.workspace_id AS workspaceId, f.bot_id AS ownerId, g.accepted
   FROM bot_knowledge_shares g JOIN bot_folders f ON g.project_id=f.project_id
   WHERE f.bot_id=:botId OR g.recipient_id=:botId ORDER BY g.rowid DESC`)
      .all({ botId }) as Grant[];
  }
  share({
    id,
    projectId,
    jobId,
    recipientId,
  }: {
    id: string;
    projectId: string;
    jobId: string;
    recipientId: string;
  }) {
    return !!this.db
      .prepare(
        "INSERT OR IGNORE INTO bot_knowledge_shares(id,project_id,job_id,recipient_id) VALUES(:id,:projectId,:jobId,:recipientId)",
      )
      .run({ id, projectId, jobId, recipientId }).changes;
  }
  accept(id: string, recipientId: string) {
    return !!this.db
      .prepare(
        "UPDATE bot_knowledge_shares SET accepted=1 WHERE id=:id AND recipient_id=:recipientId AND accepted=0",
      )
      .run({ id, recipientId }).changes;
  }
  revoke(id: string) {
    return !!this.db.prepare("DELETE FROM bot_knowledge_shares WHERE id=?").run(id).changes;
  }
}
