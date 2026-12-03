import { and, asc, eq } from "drizzle-orm";
import type { Tx } from "@kipivo/db/factory";
import { bindings, projects, workspaces } from "@kipivo/db/schema";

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
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        eq(projects.kind, "git"),
        eq(projects.repoUrl, input.repoUrl),
      ),
    )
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
    .values({
      workspaceId,
      kind: "git",
      repoUrl: input.repoUrl,
      defaultBranch: input.defaultBranch,
      name,
    })
    .returning();
  if (!project) throw new Error("Project creation did not return a row");
  return project;
}

export async function findOrCreateDirectoryProject(
  tx: Tx,
  workspaceId: string,
  runnerId: string,
  input: { localPath: string; name?: string },
) {
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("no key update");
  const [existing] = await tx
    .select({ project: projects })
    .from(bindings)
    .innerJoin(projects, eq(projects.id, bindings.projectId))
    .where(
      and(
        eq(bindings.runnerId, runnerId),
        eq(bindings.localPath, input.localPath),
        eq(projects.workspaceId, workspaceId),
        eq(projects.kind, "directory"),
      ),
    )
    .orderBy(asc(projects.id))
    .limit(1);
  if (existing) return existing.project;

  const folderName =
    input.localPath
      .replace(/[/\\]+$/, "")
      .split(/[/\\]/)
      .at(-1) ?? "";
  const name = input.name?.trim() || folderName.trim().slice(0, 200).trim() || "Folder";
  const [project] = await tx
    .insert(projects)
    .values({
      workspaceId,
      kind: "directory",
      repoUrl: null,
      defaultBranch: null,
      name,
    })
    .returning();
  if (!project) throw new Error("Project creation did not return a row");
  return project;
}
