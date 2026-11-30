import type { SandboxMachine, SandboxProvider } from "./provider";

export interface DockerProviderOptions {
  image: string;
  executor?: "mock" | "acp";
  network?: string;
  commandTimeoutMs?: number;
}

const labelKey = "com.kipivo.sandbox.computer";
const volumePath = "/var/lib/kipivo";
const machineId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function dockerSandboxNames(id: string) {
  if (!machineId.test(id)) throw new Error("Invalid sandbox Computer ID");
  return { container: `kipivo-computer-${id}`, volume: `kipivo-computer-${id}-workspace` };
}

class DockerOperationError extends Error {
  constructor(operation: string) {
    super(`Sandbox Docker operation failed (${operation})`);
  }
}

export function createDockerProvider(options: DockerProviderOptions): SandboxProvider<"docker"> {
  if (!options.image || options.image.startsWith("-") || /\s/.test(options.image))
    throw new Error("Invalid sandbox Docker image");
  if (options.network && (!/^[\w][\w.-]*$/.test(options.network) || options.network === "host"))
    throw new Error("Invalid isolated sandbox Docker network");
  const timeout = options.commandTimeoutMs ?? 120_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1)
    throw new Error("Sandbox Docker command timeout must be a positive integer");

  async function docker(operation: string, args: string[], input?: unknown) {
    const command = Bun.spawn(["docker", ...args], {
      stdin: input === undefined ? "ignore" : new Blob([JSON.stringify(input)]),
      stdout: "pipe",
      stderr: "ignore",
      signal: AbortSignal.timeout(timeout),
    });
    // Don't surface child output (it can include Git remotes or privileged browser data).
    const reader = command.stdout.getReader();
    const decoder = new TextDecoder();
    let output = "";
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 4 * 1024 * 1024) throw new DockerOperationError(operation);
        output += decoder.decode(chunk.value, { stream: true });
      }
      if ((await command.exited) !== 0) throw new DockerOperationError(operation);
      return output + decoder.decode();
    } catch {
      command.kill("SIGKILL");
      await command.exited.catch(() => undefined);
      throw new DockerOperationError(operation);
    } finally {
      reader.releaseLock();
    }
  }

  function exec(
    machine: SandboxMachine,
    helper: "kipivo-sandbox-configure" | "kipivo-sandbox-prepare" | "kipivo-browser-admin",
    data: unknown,
  ) {
    return docker(
      helper,
      ["exec", "--user", "0", "-i", dockerSandboxNames(machine.id).container, helper],
      data,
    );
  }

  async function browser(machine: SandboxMachine, request: unknown): Promise<unknown> {
    const output = await exec(machine, "kipivo-browser-admin", request);
    try {
      return JSON.parse(output) as unknown;
    } catch {
      throw new DockerOperationError("kipivo-browser-admin");
    }
  }

  async function containerState(id: string) {
    const { container } = dockerSandboxNames(id);
    const listed = await docker("list container", [
      "container",
      "ls",
      "--all",
      "--quiet",
      "--filter",
      `name=^/${container}$`,
    ]);
    if (!listed.trim()) return;
    const state = await docker("inspect container", [
      "container",
      "inspect",
      "--format",
      `{{index .Config.Labels "${labelKey}"}} {{.State.Running}}`,
      container,
    ]);
    const [owner, running] = state.trim().split(" ");
    if (owner !== id || (running !== "true" && running !== "false"))
      throw new Error("Sandbox Docker container ownership mismatch");
    return { running: running === "true" };
  }

  async function createMachine(id: string) {
    const { container, volume } = dockerSandboxNames(id);
    await docker("create volume", ["volume", "create", "--label", `${labelKey}=${id}`, volume]);
    const owner = await docker("inspect volume", [
      "volume",
      "inspect",
      "--format",
      `{{index .Labels "${labelKey}"}}`,
      volume,
    ]);
    if (owner.trim() !== id) throw new Error("Sandbox Docker volume ownership mismatch");
    await docker("create container", [
      "container",
      "create",
      "--name",
      container,
      "--label",
      `${labelKey}=${id}`,
      "--security-opt",
      "no-new-privileges",
      "--shm-size",
      "256m",
      "--mount",
      `type=volume,src=${volume},dst=${volumePath}`,
      ...(options.network ? ["--network", options.network] : []),
      "--env",
      `KIPIVO_SANDBOX_EXECUTOR=${options.executor ?? "acp"}`,
      options.image,
    ]);
  }

  return {
    kind: "docker",
    async start(machine, registration) {
      const state = await containerState(machine.id);
      if (!state) await createMachine(machine.id);
      if (!state?.running) {
        await docker("start container", [
          "container",
          "start",
          dockerSandboxNames(machine.id).container,
        ]);
      }
      await exec(machine, "kipivo-sandbox-configure", {
        control_plane_url: registration.controlPlaneUrl,
        runner_id: machine.runnerId,
        runner_token: registration.runnerToken,
      });
    },
    async prepare(machine, project) {
      if (!machineId.test(project.id) || !allowedGitRemote(project.repoUrl))
        throw new Error("Sandbox requires a network Git remote");
      const path = await exec(machine, "kipivo-sandbox-prepare", {
        runner_id: machine.runnerId,
        project_id: project.id,
        repo_url: project.repoUrl,
        default_branch: project.defaultBranch,
      });
      const checkout = path.trim();
      const expected = `${volumePath}/executor/repositories/${project.id.toLowerCase()}`;
      if (checkout !== expected) throw new Error("Sandbox checkout path mismatch");
      return checkout;
    },
    async suspend(machine) {
      if (!(await containerState(machine.id))?.running) return true;
      const status = (await browser(machine, { op: "status" })) as {
        ok?: boolean;
        result?: { leaseActive?: boolean };
      } | null;
      if (status?.ok !== true || typeof status.result?.leaseActive !== "boolean")
        throw new Error("Sandbox browser lease status unavailable");
      if (status.result.leaseActive) return false;
      await docker("stop container", [
        "container",
        "stop",
        "--timeout",
        "10",
        dockerSandboxNames(machine.id).container,
      ]);
      return true;
    },
    browser,
  };
}

export function allowedGitRemote(remote: string) {
  if (
    !remote ||
    remote.length > 2000 ||
    /[\s\\]/.test(remote) ||
    [...remote].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    return false;
  if (!remote.includes("://"))
    return /^(?:[\w.-]+@)?[\w.-]+:[\w./~%+-]+$/.test(remote) && !remote.includes("::");
  try {
    const url = new URL(remote);
    return (
      ["https:", "http:", "git:", "ssh:"].includes(url.protocol) &&
      !!url.hostname &&
      url.pathname.length > 1 &&
      !url.password &&
      (!url.username || url.protocol === "ssh:") &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
