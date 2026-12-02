import { useEffect, useState } from "react";
import { z } from "zod";
import { authRequest } from "./auth";

const providerConfig = z.object({
  emailPassword: z.literal(true),
  github: z.boolean(),
  allowSignup: z.boolean(),
  devLogin: z.boolean(),
  passwordReset: z.boolean(),
  turnstileSiteKey: z.string().optional(),
});

export type AuthProviders = z.infer<typeof providerConfig>;

export function useAuthProviders() {
  const [providers, setProviders] = useState<AuthProviders | "error">();
  useEffect(() => {
    let active = true;
    void authRequest("providers")
      .then(providerConfig.parse)
      .then(
        (config) => {
          if (active) setProviders(config);
        },
        () => {
          if (active) setProviders("error");
        },
      );
    return () => {
      active = false;
    };
  }, []);
  return providers;
}
