import type { createDesktopAuthClient } from "@kipivo/auth/client/desktop";

const client_id = "kipivo-desktop";
const grant_type = "urn:ietf:params:oauth:grant-type:device_code";

type Exchange =
  | { state: "authorized"; token: string }
  | { state: "pending" | "slowDown" }
  | { state: "retry"; delay: number };

export type Viewer =
  | { state: "signedOut" }
  | { state: "offline" }
  | { state: "signedIn"; owner: string; user: { name: string; email: string } };

// A session token rotates and names and email addresses can change. Keep the
// server's stable user ID inside the adapter, scoped to this installation's issuer.
async function historyOwner(origin: string, id: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([origin, id]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Some system WebViews support AbortController but lack AbortSignal.any and timeout.
async function withDeadline<T>(request: (signal: AbortSignal) => Promise<T>, cancel?: AbortSignal) {
  if (cancel?.aborted) throw "ACCOUNT_UNAVAILABLE";
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 10_000);
  cancel?.addEventListener("abort", abort, { once: true });
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener("abort", abort);
  }
}

function bearer(token: string, signal: AbortSignal) {
  return {
    auth: { type: "Bearer", token } as const,
    signal,
    disableSignal: true,
  };
}

function retryDelay(headers: Headers) {
  let delay = 0;
  for (const name of ["retry-after", "x-retry-after"]) {
    const value = headers.get(name);
    if (value && /^\d+$/.test(value)) delay = Math.max(delay, Number(value) * 1000);
  }
  return delay;
}

export function deviceClient(origin: string, transport?: typeof fetch) {
  // Local chat and a signed-out startup do not need to initialize the auth SDK.
  let client: ReturnType<typeof createDesktopAuthClient> | undefined;
  async function connect() {
    if (client) return client;
    const { createDesktopAuthClient } = await import("@kipivo/auth/client/desktop");
    return (client ??= createDesktopAuthClient(origin, transport));
  }

  async function issue(cancel: AbortSignal) {
    const auth = await connect();
    const result = await withDeadline(
      (signal) => auth.device.code({ client_id }, { signal }),
      cancel,
    ).catch(() => null);
    if (result?.error?.status === 429) throw "ACCOUNT_LIMITED";
    const codes = result?.data;
    if (
      !codes ||
      typeof codes.user_code !== "string" ||
      !/^[A-HJ-NP-Z2-9]{8}$/.test(codes.user_code) ||
      typeof codes.device_code !== "string" ||
      !codes.device_code ||
      !Number.isInteger(codes.expires_in) ||
      codes.expires_in < 1 ||
      codes.expires_in > 600 ||
      !Number.isInteger(codes.interval) ||
      codes.interval < 1 ||
      codes.interval > codes.expires_in
    )
      throw "ACCOUNT_UNAVAILABLE";
    return {
      code: codes.user_code,
      deviceCode: codes.device_code,
      lifetime: codes.expires_in * 1000,
      interval: codes.interval * 1000,
    };
  }

  async function exchange(device_code: string): Promise<Exchange> {
    // Let in-flight exchanges finish so a late authorization can be revoked.
    const auth = await connect();
    let delay = 0;
    const result = await withDeadline((signal) =>
      auth.device.token(
        { client_id, grant_type, device_code },
        {
          signal,
          onResponse({ response }) {
            delay = retryDelay(response.headers);
          },
        },
      ),
    ).catch(() => null);
    const error = result?.error;
    if (
      !result ||
      (error && (error.status >= 500 || error.status === 408 || error.status === 429))
    ) {
      return { state: "retry", delay };
    }
    if (error) {
      if (error.status === 400 && "error" in error) {
        switch (error.error) {
          case "authorization_pending":
            return { state: "pending" };
          case "slow_down":
            return { state: "slowDown" };
          case "access_denied":
            throw "ACCOUNT_DENIED";
          case "invalid_grant":
          case "expired_token":
            throw "ACCOUNT_EXPIRED";
        }
      }
      throw "ACCOUNT_UNAVAILABLE";
    }
    const token = result.data?.access_token;
    if (typeof token !== "string" || !/^[A-Za-z0-9._~+/=-]{1,4096}$/.test(token)) {
      throw "ACCOUNT_UNAVAILABLE";
    }
    return { state: "authorized", token };
  }

  async function viewer(token: string, cancel: AbortSignal): Promise<Viewer> {
    try {
      const auth = await connect();
      const { data, error } = await withDeadline(
        (signal) => auth.getSession({ fetchOptions: bearer(token, signal) }),
        cancel,
      );
      if (
        (!error && data === null) ||
        (error?.status === 401 && error.code === "INVALID_DESKTOP_SESSION")
      )
        return { state: "signedOut" };
      const user = data?.user;
      if (
        !error &&
        typeof user?.id === "string" &&
        user.id.trim() &&
        typeof user.name === "string" &&
        typeof user.email === "string"
      ) {
        return {
          state: "signedIn",
          owner: await historyOwner(origin, user.id),
          user: { name: user.name, email: user.email },
        };
      }
    } catch {
      // Timeouts and invalid responses leave the saved credential intact.
    }
    return { state: "offline" };
  }

  async function revoke(token: string) {
    try {
      const auth = await connect();
      const result = await withDeadline((signal) =>
        auth.signOut({ fetchOptions: bearer(token, signal) }),
      );
      return result.data?.success === true;
    } catch {
      return false;
    }
  }

  return { issue, exchange, viewer, revoke };
}
