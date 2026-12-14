import { createAuthClient } from "better-auth/client";

export function createKipivoAuthClient(baseURL: string) {
  return createAuthClient({ baseURL });
}
