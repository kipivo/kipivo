import { and, asc, eq } from "drizzle-orm";
import type { Tx } from "@kipivo/db/factory";
import { projects, workspaces } from "@kipivo/db/schema";

export async function findOrCreateProjectByRepo(
  tx: Tx,
  workspaceId: string,
  input: { repoUrl: string; defaultBranch: string; name?: string },
) {
  // Serialize repository lookups from different runners in the same workspace.
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("no key update");
  const [existing] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.repoUrl, input.repoUrl)))
    .orderBy(asc(projects.id))
    .limit(1);
  if (existing) return existing;

  const repoName =
    input.repoUrl
      .replace(/[/\\]+$/, "")
      .split(/[/\\:]/)
      .at(-1) ?? "";
  const name =
    input.name ??
    (repoName
      .replace(/\.git$/, "")
      .trim()
      .slice(0, 200)
      .trim() ||
      "Repository");
  const [project] = await tx
    .insert(projects)
    .values({ workspaceId, repoUrl: input.repoUrl, defaultBranch: input.defaultBranch, name })
    .returning();
  if (!project) throw new Error("Project creation did not return a row");
  return project;
}
