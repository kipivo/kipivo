import { z } from "zod";
import { allowedGitRemote } from "./docker";
import { flyCrypto } from "./fly-crypto";
import type { SandboxMachine, SandboxProvider } from "./provider";

type FlyOptions = {
  app: string;
  region: string;
  image: string;
  token: string;
  volumeSizeGb: number;
  fetch?: typeof globalThis.fetch;
};

const owner = "kipivo_computer";
const store = "/var/lib/kipivo";
const uuid = z.uuid();
const safeId = z.string().regex(/^[a-z0-9_]{1,48}$/);
const machineDto = z.object({
  id: safeId,
  name: z.string(),
  region: z.string(),
  state: z.string(),
  config: z
    .object({
      metadata: z.record(z.string(), z.string()).optional(),
      mounts: z.array(z.object({ volume: safeId, path: z.string() })).optional(),
    })
    .optional(),
});
const volumeDto = z.object({
  id: safeId,
  name: z.string(),
  region: z.string(),
  encrypted: z.literal(true),
  attached_machine_id: safeId.nullish(),
});
const execDto = z.object({
  exit_code: z.literal(0).optional(),
  exit_signal: z.literal(0).optional(),
  stdout: z.string().min(1),
});

type Machine = z.infer<typeof machineDto>;
type Op = "configure" | "prepare" | "browser" | "renew";

async function boundedJson(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing Fly response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4 * 1024 * 1024) throw new Error("Fly response exceeds limit");
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export function createFlyProvider(options: FlyOptions): SandboxProvider<"fly"> {
  if (
    !/^[a-z][a-z0-9-]{0,61}$/.test(options.app) ||
    !/^[a-z]{3}$/.test(options.region) ||
    !/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(options.image) ||
    !options.token ||
    !Number.isSafeInteger(options.volumeSizeGb) ||
    options.volumeSizeGb < 1
  ) {
    throw new Error("Invalid Fly Sandbox configuration");
  }
  const baseUrl = new URL(`https://api.machines.dev/v1/apps/${options.app}/`);
  const fetcher = options.fetch ?? fetch;
  async function request<T>(
    path: string,
    method: "GET" | "POST" | "DELETE",
    schema?: z.ZodType<T>,
    body?: unknown,
  ): Promise<T | undefined> {
    try {
      const response = await fetcher(new URL(path, baseUrl), {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(65_000),
        headers: {
          Authorization: `Bearer ${options.token}`,
          ...(body !== undefined && { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.ok) {
        if (!schema) {
          void response.body?.cancel().catch(() => {});
          return;
        }
        return schema.parse(await boundedJson(response));
      }
      void response.body?.cancel().catch(() => {});
    } catch {
      // No upstream payload, URL, token, or guest output is included in the error.
    }
    throw new Error("Fly Sandbox operation failed");
  }

  function names(machine: SandboxMachine) {
    const id = uuid.parse(machine.id).toLowerCase();
    return { id, machine: `kipivo-${id}`, volume: `k_${id.replaceAll("-", "").slice(0, 26)}` };
  }

  async function listMachine(target: SandboxMachine) {
    const name = names(target);
    const matches = (
      (await request("machines?include_deleted=false", "GET", z.array(machineDto))) ?? []
    ).filter((machine) => machine.name === name.machine && machine.state !== "destroyed");
    const [machine] = matches;
    if (
      matches.length > 1 ||
      (machine &&
        (machine.region !== options.region || machine.config?.metadata?.[owner] !== name.id))
    ) {
      throw new Error("Fly Sandbox ownership mismatch");
    }
    return machine;
  }

  async function volume(target: SandboxMachine, create: boolean) {
    const { volume: name } = names(target);
    const volumes =
      (await request("volumes", "GET", z.array(volumeDto.partial({ encrypted: true })))) ?? [];
    const matches = volumes.filter((volume) => volume.name === name);
    const [existing] = matches;
    if (
      matches.length > 1 ||
      (existing && (existing.region !== options.region || existing.encrypted !== true))
    ) {
      throw new Error("Fly Sandbox volume mismatch");
    }
    return (
      existing ??
      (create
        ? await request("volumes", "POST", volumeDto, {
            name,
            region: options.region,
            size_gb: options.volumeSizeGb,
            encrypted: true,
          })
        : undefined)
    );
  }

  async function wait(machine: Machine, state: "started" | "stopped" | "destroyed") {
    await request(`machines/${machine.id}/wait?state=${state}&timeout=60`, "GET");
  }

  async function createMachine(target: SandboxMachine) {
    const name = names(target);
    const disk = await volume(target, true);
    if (!disk || disk.attached_machine_id) throw new Error("Fly Sandbox volume unavailable");
    const machine = await request("machines", "POST", machineDto, {
      name: name.machine,
      region: options.region,
      skip_launch: true,
      skip_service_registration: true,
      config: {
        image: options.image,
        env: { KIPIVO_SANDBOX_METERED: "1" },
        metadata: { [owner]: name.id },
        mounts: [{ volume: disk.id, path: store }],
        restart: { policy: "no" },
      },
    });
    if (!machine || machine.config?.metadata?.[owner] !== name.id)
      throw new Error("Unexpected Fly Sandbox");
    return machine;
  }

  async function exec(machine: Machine, cmd: string, stdin?: string) {
    const reply = await request(`machines/${machine.id}/exec`, "POST", execDto, {
      cmd,
      stdin,
      timeout: 45,
    });
    if (!reply) throw new Error("Fly Sandbox helper unavailable");
    return reply.stdout;
  }

  async function rpc(machine: Machine, op: Op, data: unknown) {
    try {
      const key = z
        .string()
        .regex(/^[\w-]{40,100}$/)
        .parse(JSON.parse(await exec(machine, "/usr/local/bin/kipivo-fly-key")));
      const crypto = flyCrypto(key);
      const input = JSON.stringify(crypto.seal({ op, data }));
      const stdout = await exec(machine, "/usr/local/bin/kipivo-fly-rpc", input);
      const reply = z.object({ value: z.unknown() }).parse(crypto.open(JSON.parse(stdout)));
      return reply.value;
    } catch {
      throw new Error("Fly Sandbox guest operation failed");
    }
  }

  async function active(target: SandboxMachine) {
    const machine = await listMachine(target);
    if (machine?.state !== "started") throw new Error("Fly Sandbox is not running");
    return machine;
  }

  async function stop(machine: Machine) {
    if (machine.state === "stopped" || machine.state === "created") return;
    await request(`machines/${machine.id}/stop`, "POST");
    await wait(machine, "stopped");
  }

  return {
    kind: "fly",
    async start(target, registration) {
      if (!registration.leaseUntil) throw new Error("Fly Sandbox requires a paid lease");
      const machine = (await listMachine(target)) ?? (await createMachine(target));
      if (machine.state !== "started") {
        await request(`machines/${machine.id}/start`, "POST");
        await wait(machine, "started");
      }
      await rpc(machine, "configure", {
        control_plane_url: registration.controlPlaneUrl,
        runner_id: target.runnerId,
        runner_token: registration.runnerToken,
        leaseUntil: registration.leaseUntil.toISOString(),
      });
    },
    async prepare(target, project) {
      const projectId = uuid.parse(project.id).toLowerCase();
      if (!allowedGitRemote(project.repoUrl))
        throw new Error("Sandbox requires a network Git remote");
      const path = await rpc(await active(target), "prepare", {
        runner_id: target.runnerId,
        project_id: projectId,
        repo_url: project.repoUrl,
        default_branch: project.defaultBranch,
      });
      const expected = `${store}/executor/repositories/${projectId}`;
      if (path !== expected) throw new Error("Sandbox checkout path mismatch");
      return expected;
    },
    async browser(target, request) {
      return rpc(await active(target), "browser", request);
    },
    async renew(target, leaseUntil) {
      await rpc(await active(target), "renew", { leaseUntil: leaseUntil.toISOString() });
    },
    async suspend(target) {
      const machine = await listMachine(target);
      if (!machine || machine.state === "stopped" || machine.state === "created") return true;
      if (machine.state !== "started") return false;
      const status = z
        .object({ ok: z.literal(true), result: z.object({ leaseActive: z.boolean() }) })
        .parse(await rpc(machine, "browser", { op: "status" }));
      if (status.result.leaseActive) return false;
      await stop(machine);
      return true;
    },
    async stop(target) {
      const machine = await listMachine(target);
      if (machine) await stop(machine);
    },
    async destroy(target) {
      const machine = await listMachine(target);
      if (machine) {
        await stop(machine);
        await request(`machines/${machine.id}`, "DELETE");
      }
      const disk = await volume(target, false);
      if (disk) {
        if (disk.attached_machine_id) throw new Error("Fly Sandbox volume is still attached");
        await request(`volumes/${disk.id}`, "DELETE");
      }
    },
  };
}
