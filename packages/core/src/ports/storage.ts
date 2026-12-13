import type { WorkspaceEvent } from "@kipivo/protocol/client";
import type {
  Approval,
  Bot,
  Checkpoint,
  Project,
  PtySession,
  ReviewComment,
  Run,
  RunStatus,
  Task,
  Workspace,
  CommandReceiptRecord,
  DeviceNonce,
  EnqueueOutboxInput,
  MarkOutboxStatusInput,
  OutboxRecord,
  ResolveApprovalInput,
  ResolveReviewCommentInput,
  UpdatePtySessionInput,
  UpdateRunStateInput,
  WorkspaceEventKey,
  WorkspaceEventQuery,
} from "@kipivo/protocol/domain";

export interface WorkspaceRepository {
  insert(workspace: Workspace): void;
  get(id: string): Workspace | null;
  list(): Workspace[];
}
export interface ProjectRepository {
  insert(project: Project): void;
  get(id: string): Project | null;
  list(workspaceId: string): Project[];
}
export interface TaskRepository {
  insert(task: Task): void;
  get(id: string): Task | null;
}
export interface RunRepository {
  insert(run: Run): void;
  get(id: string): Run | null;
  getByExecutionId(executionId: string): Run | null;
  listByStatuses(statuses: readonly RunStatus[]): Run[];
  updateState(input: UpdateRunStateInput): Run | null;
}
export interface ApprovalRepository {
  insert(approval: Approval): void;
  list(workspaceId: string): Approval[];
  get(id: string): Approval | null;
  resolve(input: ResolveApprovalInput): Approval | null;
}
export interface CheckpointRepository {
  insert(checkpoint: Checkpoint): void;
  get(id: string): Checkpoint | null;
}
export interface PtyRepository {
  insert(pty: PtySession): void;
  listActiveIds(): string[];
  get(id: string): PtySession | null;
  update(input: UpdatePtySessionInput): void;
}
export interface ReviewRepository {
  insert(comment: ReviewComment): void;
  get(id: string): ReviewComment | null;
  list(runId: string): ReviewComment[];
  resolve(input: ResolveReviewCommentInput): ReviewComment | null;
}
export interface ReceiptRepository {
  get(commandId: string): CommandReceiptRecord | null;
  hasDeviceNonce(input: DeviceNonce): boolean;
  insert(receipt: CommandReceiptRecord): void;
}
export interface EventRepository {
  has(key: WorkspaceEventKey): boolean;
  append(event: Omit<WorkspaceEvent, "workspaceSeq">): WorkspaceEvent;
  listAfter(input: WorkspaceEventQuery): WorkspaceEvent[];
}
export interface OutboxRepository {
  enqueue(input: EnqueueOutboxInput): void;
  listPending(limit?: number): OutboxRecord[];
  markStatus(input: MarkOutboxStatusInput): void;
}

export interface StoragePort {
  readonly bots: { forWorkspace(workspaceId: string): Bot | undefined };
  readonly workspaces: WorkspaceRepository;
  readonly projects: ProjectRepository;
  readonly tasks: TaskRepository;
  readonly runs: RunRepository;
  readonly approvals: ApprovalRepository;
  readonly checkpoints: CheckpointRepository;
  readonly ptys: PtyRepository;
  readonly reviews: ReviewRepository;
  readonly receipts: ReceiptRepository;
  readonly events: EventRepository;
  readonly outbox: OutboxRepository;
  runInTransaction<T>(fn: () => T): T;
}
