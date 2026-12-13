import type { WorkspaceEvent } from "@kipivo/protocol/client";

type Kind = WorkspaceEvent["entityType"] | "execution";
const references: Record<string, Kind> = {
  workspaceId: "workspace",
  projectId: "project",
  taskId: "task",
  runId: "run",
  parentRunId: "run",
  executionId: "execution",
  checkpointId: "checkpoint",
  forkFromCheckpointId: "checkpoint",
  approvalId: "approval",
  artifactId: "artifact",
  ptyId: "pty",
  commentId: "review_comment",
};
const lists: Record<string, Kind> = {
  downgradedRunIds: "run",
  expiredApprovalIds: "approval",
  remappedProjectIds: "project",
  unmappedProjectIds: "project",
};
const nested: Record<string, Kind> = {
  workspace: "workspace",
  project: "project",
  task: "task",
  run: "run",
  approval: "approval",
  checkpoint: "checkpoint",
  artifact: "artifact",
  pty: "pty",
  comment: "review_comment",
};

// Rewrite only known reference fields. Audit text, digests and arbitrary tool data are opaque.
export class WorkspaceIdRemapper {
  constructor(private readonly maps: Record<Kind, Map<string, string>>) {}
  register(event: WorkspaceEvent, id: string) {
    const map = this.maps[event.entityType];
    if (!map.has(event.entityId)) map.set(event.entityId, id);
  }
  lookup(kind: Kind, id: string) {
    return this.maps[kind].get(id) ?? id;
  }
  payload(value: unknown, entity: Kind): unknown {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const result = { ...value } as Record<string, unknown>;
    for (const [key, item] of Object.entries(result)) {
      const ref =
        key === "id" ? entity : Object.hasOwn(references, key) ? references[key] : undefined;
      if (ref && typeof item === "string") result[key] = this.lookup(ref, item);
      else if (Object.hasOwn(nested, key)) result[key] = this.payload(item, nested[key]!);
      else if (Object.hasOwn(lists, key) && Array.isArray(item))
        result[key] = item.map((id) =>
          typeof id === "string" ? this.lookup(lists[key]!, id) : id,
        );
    }
    return result;
  }
}
