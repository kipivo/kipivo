import type { RpcOutput } from "@kipivo/protocol";

export type DeviceFilter = "all" | "sandbox" | { runnerId: string };
export type Device = { kind: "sandbox" } | { kind: "local"; runnerId: string; name?: string };
export type Runner = RpcOutput["runners"]["list"][number];
type BotDevice = Pick<RpcOutput["bots"]["list"][number], "sandboxComputerId" | "preferredRunnerId">;

export function assignedDevice(
  runners: ReadonlyMap<string, Pick<Runner, "kind" | "name">>,
  bot?: BotDevice,
  actualRunnerId?: string | null,
): Device | undefined {
  if (!actualRunnerId && bot?.sandboxComputerId) return { kind: "sandbox" };
  const runnerId = actualRunnerId || bot?.preferredRunnerId;
  if (!runnerId) return;
  const runner = runners.get(runnerId);
  return runner?.kind === "sandbox"
    ? { kind: "sandbox" }
    : { kind: "local", runnerId, name: runner?.name };
}

export function matchesDevice(filter: DeviceFilter, device?: Device) {
  if (filter === "all") return true;
  if (filter === "sandbox") return device?.kind === "sandbox";
  return device?.kind === "local" && device.runnerId === filter.runnerId;
}

export function sameDevice(filter: DeviceFilter, choice: DeviceFilter) {
  if (typeof filter === "string" || typeof choice === "string") return filter === choice;
  return filter.runnerId === choice.runnerId;
}
