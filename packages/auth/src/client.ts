import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/client";

export function createKipivoAuthClient(baseURL: string) {
  return createAuthClient({ baseURL, plugins: [emailOTPClient()] });
}
