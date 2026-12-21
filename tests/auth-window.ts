import { setTimeout as delay } from "node:timers/promises";

type AuthResponse = {
  status(): number;
  headers(): Record<string, string>;
};

// Parallel browser tests share one loopback IP in production. Honor a single
// short server-requested wait, and surface any repeated or unexpected limit.
export async function withinAuthLimit<T extends AuthResponse>(
  submit: () => Promise<T>,
): Promise<T> {
  const result = await submit();
  if (result.status() !== 429) return result;
  const headers = result.headers();
  const seconds = Number(headers["retry-after"] ?? headers["x-retry-after"]);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 10) return result;
  await delay(seconds * 1000);
  return submit();
}
