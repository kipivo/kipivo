import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type { RunnerPort } from "@kipivo/core";
import {
  RunnerToCoreMessageSchema,
  type CoreToRunnerMessage,
  type RunnerToCoreMessage,
} from "@kipivo/protocol/runner";

export interface StdioRunnerClientOptions {
  binaryPath: string;
  stateDir: string;
  runnerId?: string;
  maxConcurrency?: number;
}

export class StdioRunnerClient implements RunnerPort {
  readonly #options: StdioRunnerClientOptions;
  readonly #handlers = new Set<(message: RunnerToCoreMessage) => void>();
  readonly #disconnectHandlers = new Set<(reason: string) => void>();
  #child: ChildProcessWithoutNullStreams | null = null;
  #helloResolve: ((hello: Extract<RunnerToCoreMessage, { type: "runner.hello" }>) => void) | null =
    null;
  #connected = false;

  constructor(options: StdioRunnerClientOptions) {
    this.#options = options;
  }

  get connected(): boolean {
    return this.#connected;
  }

  async start(): Promise<Extract<RunnerToCoreMessage, { type: "runner.hello" }>> {
    if (this.#child) {
      throw new Error("StdioRunnerClient already started");
    }

    const args = [
      "--stdio",
      "--state-dir",
      this.#options.stateDir,
      "--runner-id",
      this.#options.runnerId ?? "runner_local",
      "--max-concurrency",
      String(this.#options.maxConcurrency ?? 4),
    ];

    let rejectHandshake!: (error: Error) => void;
    const helloPromise = new Promise<Extract<RunnerToCoreMessage, { type: "runner.hello" }>>(
      (resolve, reject) => {
        rejectHandshake = reject;
        this.#helloResolve = resolve;
      },
    );

    const child = spawn(this.#options.binaryPath, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#child = child;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      try {
        const parsed = RunnerToCoreMessageSchema.parse(JSON.parse(line));
        if (parsed.type === "runner.hello") {
          if (!parsed.capabilities.some((cap: string) => cap === "bot_sandbox")) {
            rejectHandshake(new Error("Runner missing bot_sandbox capability"));
            child.kill("SIGKILL");
            return;
          }
          this.#connected = true;
          this.#helloResolve?.(parsed);
          this.#helloResolve = null;
        }
        for (const handler of this.#handlers) {
          handler(parsed);
        }
      } catch {
        // Ignore non-protocol noise on stdout
      }
    });

    child.once("exit", (code, signal) => {
      this.#connected = false;
      this.#child = null;
      rl.close();
      const reason = `Runner exited (code=${String(code)}, signal=${String(signal)})`;
      for (const handler of this.#disconnectHandlers) {
        handler(reason);
      }
    });

    child.once("error", (err) => {
      this.#connected = false;
      this.#child = null;
      rl.close();
      const reason = `Runner process error: ${err.message}`;
      for (const handler of this.#disconnectHandlers) {
        handler(reason);
      }
    });

    const timeout = setTimeout(() => {
      rejectHandshake(new Error("Timed out waiting for runner.hello"));
      child.kill("SIGKILL");
    }, 10_000);
    child.once("error", rejectHandshake);
    child.once("exit", () => rejectHandshake(new Error("Runner exited before runner.hello")));
    try {
      return await helloPromise;
    } finally {
      clearTimeout(timeout);
      this.#helloResolve = null;
    }
  }

  async send(message: CoreToRunnerMessage): Promise<void> {
    if (!this.#child || !this.#child.stdin.writable) {
      throw new Error("Runner process is not connected");
    }
    const line = `${JSON.stringify(message)}\n`;
    await new Promise<void>((resolve, reject) => {
      this.#child!.stdin.write(line, "utf8", (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  onMessage(handler: (message: RunnerToCoreMessage) => void): () => void {
    this.#handlers.add(handler);
    return () => this.#handlers.delete(handler);
  }

  onDisconnect(handler: (reason: string) => void): () => void {
    this.#disconnectHandlers.add(handler);
    return () => this.#disconnectHandlers.delete(handler);
  }

  async shutdown(reason = "daemon shutdown", gracePeriodMs = 3000): Promise<void> {
    const child = this.#child;
    if (!child) return;

    const exitPromise = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });

    try {
      await this.send({ type: "runner.shutdown", reason, gracePeriodMs });
    } catch {
      // Ignore write failures if already closing
    }

    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
    }, gracePeriodMs);

    try {
      await exitPromise;
    } finally {
      clearTimeout(timeout);
      this.#connected = false;
      this.#child = null;
    }
  }
}
