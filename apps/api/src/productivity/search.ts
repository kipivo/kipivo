import { sql, type SQL } from "drizzle-orm";
import type { RpcInput, searchKind } from "@kipivo/protocol";
import type { z } from "zod";
import { requireWorkspaceAccess } from "../access";
import type { Db } from "@kipivo/db/factory";

type Kind = z.infer<typeof searchKind>;
type Hit = {
  id: string;
  kind: Kind;
  scopeId: string | null;
  parentId: string | null;
  title: string | null;
  body: string | null;
  alternate: string | null;
};

function excerpt(body: string, q: string) {
  const pattern = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const first =
    new RegExp(pattern, "iu").exec(body) ??
    new RegExp(
      q
        .split(/\s+/)
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)
        .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|"),
      "iu",
    ).exec(body);
  const start = Math.max(0, (first?.index ?? 0) - 70);
  const end = Math.min(body.length, start + 220);
  const text = (start ? "…" : "") + body.slice(start, end) + (end < body.length ? "…" : "");
  const matchPattern = new RegExp(
    pattern +
      "|" +
      q
        .split(/\s+/)
        .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|"),
    "giu",
  );
  const matches = [...text.matchAll(matchPattern)]
    .filter((match) => !!match[0])
    .map((match) => [match.index, match.index + match[0].length] as [number, number]);
  return { excerpt: Buffer.from(text).toString(), matches };
}

export async function searchWorkspace(db: Db, userId: string, input: RpcInput["search"]["query"]) {
  const { q, kinds, limit = 20, workspaceId } = input;
  await requireWorkspaceAccess(db, userId, workspaceId);
  const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
  const document = (column: SQL) => sql`to_tsvector('simple'::regconfig, coalesce(${column}, ''))`;
  const tsQuery = sql`plainto_tsquery('simple'::regconfig, ${q})`;
  const match = (column: SQL) =>
    sql`(${column} ilike ${like} or ${document(column)} @@ ${tsQuery})`;
  const score = (column: SQL) =>
    sql`(case when ${column} ilike ${like} then 1 else 0 end + ts_rank(${document(column)}, ${tsQuery}))`;
  const byKind = {
    message: sql`select m.id, 'message' as kind, m.bot_id as "scopeId", null::uuid as "parentId",
      b.name as title, m.content as body, null::text as alternate, ${score(sql`m.content`)} as score
      from messages m join bots b on b.id = m.bot_id
      where b.workspace_id = ${workspaceId} and b.deleted_at is null and ${match(sql`m.content`)}`,
    task: sql`select t.id, 'task' as kind, t.project_id as "scopeId", null::uuid as "parentId",
      t.title as title, t.prompt as body, t.title as alternate,
      greatest(${score(sql`t.title`)} * 1.25, ${score(sql`t.prompt`)}) as score
      from tasks t join projects p on p.id = t.project_id
      where p.workspace_id = ${workspaceId} and (${match(sql`t.title`)} or ${match(sql`t.prompt`)})`,
    run: sql`select r.id, 'run' as kind, p.id as "scopeId", t.id as "parentId",
      t.title as title, r.summary as body, null::text as alternate, ${score(sql`r.summary`)} as score
      from runs r join tasks t on t.id = r.task_id join projects p on t.project_id = p.id
      where p.workspace_id = ${workspaceId} and ${match(sql`r.summary`)}`,
    memory: sql`select m.id, 'memory' as kind, m.bot_id as "scopeId", null::uuid as "parentId",
      b.name as title, m.content as body, null::text as alternate, ${score(sql`m.content`)} as score
      from memories m left join bots b on b.id = m.bot_id and b.workspace_id = m.workspace_id
      where m.workspace_id = ${workspaceId} and (m.bot_id is null or (b.id is not null and b.deleted_at is null))
        and ${match(sql`m.content`)}`,
  } satisfies Record<Kind, SQL>;
  const branches = [...new Set(kinds?.length ? kinds : (Object.keys(byKind) as Kind[]))].map(
    (kind) => byKind[kind],
  );
  const rows = await db.execute<Hit>(sql`
    select * from (${sql.join(branches, sql` union all `)}) hits order by score desc, id desc limit ${limit}
  `);
  const base = "/console/workspaces/" + workspaceId;
  return rows.map((row) => {
    const kind = row.kind;
    const task = base + "/projects/" + row.scopeId + "/tasks/";
    const targetPath =
      kind === "message"
        ? base + "/bots/" + row.scopeId + "#message-" + row.id
        : kind === "memory"
          ? (row.scopeId ? base + "/bots/" + row.scopeId : base + "/settings") + "#memory-" + row.id
          : kind === "run"
            ? task + row.parentId + "/runs/" + row.id
            : task + row.id;
    const summary = excerpt(row.body || row.title || "", q);
    const match = !summary.matches.length && row.alternate ? excerpt(row.alternate, q) : summary;
    return {
      id: row.id,
      kind,
      title: Buffer.from((row.title || "").slice(0, 200)).toString(),
      targetPath,
      ...match,
    };
  });
}
