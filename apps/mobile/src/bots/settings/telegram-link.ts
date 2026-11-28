import type { RpcOutput } from "@kipivo/protocol";

export type TelegramLink = RpcOutput["channels"]["createLink"];
export type PendingTelegramLink = TelegramLink & { previousIds: readonly string[] };

export function linkStatus(
  link: PendingTelegramLink,
  current: readonly { id: string }[],
  now: number,
) {
  if (current.some((binding) => !link.previousIds.includes(binding.id))) return "linked";
  return Date.parse(link.expiresAt) > now ? "waiting" : "expired";
}

export function linkCommand(code: string) {
  return `/kipivo_link ${code}`;
}
