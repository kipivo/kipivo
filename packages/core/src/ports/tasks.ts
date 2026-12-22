import type { Submission, Task } from "@kipivo/protocol/tasks";

// Private execution inputs stay with the task owner. Only task metadata enters the feed.
export type Job = {
  owner: string;
  task: Task;
  root: string;
  identity: string;
  provider: string;
  goal: string;
  answer: string | null;
};

export type TaskStore = {
  list(owner: string): Task[];
  pending(): Job[];
  find(owner: string, id: string): Job | "removed" | undefined;
  save(job: Job): void;
  remove(owner: string, id: string): void;
};

export type Outcome = { answer: string } | { error: NonNullable<Task["error"]> };
export type TaskPorts = {
  store: TaskStore;
  clock: {
    now(): number;
    schedule(delay: number, run: () => void): () => void;
  };
  epoch: string;
  prepare(
    input: Submission,
  ): Promise<{ project: string; identity: string; model: string } | { error: "model" | "project" }>;
  run(
    job: Job,
    progress: (activity: NonNullable<Task["activity"]>) => void,
  ): {
    result: Promise<Outcome>;
    abort(): void;
  };
  fatal(): void;
};
