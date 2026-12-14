import type {
  BotAttachment,
  Bot,
  BotFolder,
  BotHistoryEntry,
  BotQuestion,
  BotTurn,
  Project,
} from "@kipivo/protocol/domain";

export interface BotRepository {
  archived(bot: Bot, threadId: string): boolean;
  get(workspaceId: string, id: string): Bot | undefined;
  hasActiveRun(workspaceId: string, projectId?: string): boolean;
  insert(bot: Bot): void;
  update(bot: Bot): void;
  bind(bot: Bot, projectId: string, access: BotFolder["access"]): void;
  access(bot: Bot, projectId: string, access: BotFolder["access"]): void;
  unbind(bot: Bot, projectId: string): void;
  append(turn: BotTurn, requestDigest?: string): void;
  findRequest(bot: Bot, requestId: string): { turn: BotTurn; digest: string | null } | undefined;
  find(bot: Bot, field: "id" | "run_id", value: string): BotTurn | undefined;
  history(bot: Bot, threadId: string, before?: string): BotTurn[];
  attachRun(turn: BotTurn, runId: string): void;
}
export interface BotFolderPort {
  inspect(rootPath: string, existing: BotFolder[]): Pick<Project, "kind" | "name" | "rootPath">;
  valid(project: Project): boolean;
}
export interface BotAnswerPort {
  answer(input: {
    bot: Bot;
    projects: BotFolder[];
    history: BotHistoryEntry[];
    question: string;
    uiLocale?: BotQuestion["uiLocale"];
    attachments?: BotAttachment[];
    autoRoute?: boolean;
    modelProfile?: string;
    modelRevision?: string;
    fallback?: BotQuestion["fallback"];
    contextDigest?: string;
    threadId?: string;
    targetThreadId?: string;
    disableExtensions?: boolean;
    requestId?: string;
    initiatedBy?: "job" | "automation";
    search?: string;
    smartSearch?: boolean;
    signal?: AbortSignal;
    onText?: (partial: string) => void;
  }): Promise<Pick<BotTurn, "answer" | "references" | "answeredBy">>;
}
