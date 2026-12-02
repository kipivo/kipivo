import { useEffect, useState } from "react";
import { z } from "zod";
import { authRequest } from "./auth";

const factorStatus = z.object({ pending: z.boolean() });

export async function hasFactorChallenge() {
  return factorStatus.parse(await authRequest("kipivo/factor-challenge")).pending;
}

export function useFactorChallenge(enabled = true) {
  const [pending, setPending] = useState<boolean | "error">();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void hasFactorChallenge().then(
      (result) => {
        if (active) setPending(result);
      },
      () => {
        if (active) setPending("error");
      },
    );
    return () => {
      active = false;
    };
  }, [enabled]);
  return pending;
}
