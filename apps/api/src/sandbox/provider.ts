export interface SandboxMachine {
  id: string;
  runnerId: string;
}

export interface SandboxRegistration {
  controlPlaneUrl: string;
  runnerToken: string;
  leaseUntil?: Date;
}

export interface SandboxProject {
  id: string;
  repoUrl: string;
  defaultBranch: string;
}

export interface SandboxProvider<Kind extends string = string> {
  readonly kind: Kind;
  /** Idempotently start the machine with its durable workspace and registered Runner. */
  start(machine: SandboxMachine, registration: SandboxRegistration): Promise<void>;
  /** Prepare the repository from its control-plane record and return its sandbox-local path. */
  prepare(machine: SandboxMachine, project: SandboxProject): Promise<string>;
  /** Stop compute and retain the durable workspace. Return false if a human lease remains active. */
  suspend(machine: SandboxMachine): Promise<boolean>;
  /** A hosted guest stops itself if the control plane can no longer renew its paid lease. */
  renew?(machine: SandboxMachine, leaseUntil: Date): Promise<void>;
  stop?(machine: SandboxMachine): Promise<void>;
  destroy?(machine: SandboxMachine): Promise<void>;
  /** Transport for the trusted browser broker. The application validates operations and replies. */
  browser(machine: SandboxMachine, request: unknown): Promise<unknown>;
}
