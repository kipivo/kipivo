import { authClient } from "@kipivo/auth/client";
import type { ApiClient, Viewer } from "@kipivo/contract/api";
import { Button, KipivoIcon, TextField } from "@kipivo/ui";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { useEffect, useState, type SubmitEvent } from "react";

const api = createORPCClient<ApiClient>(new RPCLink({ url: "/api/rpc" }));
const unavailable = "Couldn’t reach Kipivo. Check your connection and try again.";

export function Account() {
  const [viewer, setViewer] = useState<Viewer | null>();
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = pending || viewer === undefined;

  useEffect(() => {
    const controller = new AbortController();
    void api.me(undefined, { signal: controller.signal }).then(
      (current) => setViewer(current),
      () => {
        if (controller.signal.aborted) return;
        setError(unavailable);
        setViewer(null);
      },
    );
    return () => controller.abort();
  }, []);

  async function authenticate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get("email")).trim();
    const password = String(fields.get("password"));
    const name = String(fields.get("name") ?? "").trim();
    if (creating && !name) {
      setError("Enter a name for your account.");
      return;
    }
    setPending(true);
    setError("");
    try {
      const result = creating
        ? await authClient.signUp.email({ email, password, name })
        : await authClient.signIn.email({ email, password });
      if (result.error) {
        if (result.error.status >= 500) setError(unavailable);
        else if (result.error.status === 429)
          setError("Too many attempts. Try again in a few minutes.");
        else
          setError(
            creating
              ? "Couldn’t create your account. Check the details or try signing in."
              : "The email or password is incorrect. Try again.",
          );
        return;
      }
      const current = await api.me();
      if (!current) {
        setError("Couldn’t open your session. Allow cookies and try signing in.");
        return;
      }
      setViewer(current);
      setCreating(false);
    } catch {
      setError(unavailable);
    } finally {
      setPending(false);
    }
  }

  async function signOut() {
    setPending(true);
    setError("");
    try {
      const result = await authClient.signOut();
      if (result.error) setError("Couldn’t sign out. Try again.");
      else setViewer(null);
    } catch {
      setError(unavailable);
    } finally {
      setPending(false);
    }
  }

  const action = creating ? "Create account" : "Sign in";
  const alert = error && (
    <p role="alert" className="text-center text-sm text-accent">
      {error}
    </p>
  );
  return (
    <div className="w-full min-w-0 max-w-[22rem]">
      <KipivoIcon size={84} className="mx-auto" />
      <h1 className="mt-4 text-center text-[1.875rem] leading-tight font-semibold tracking-tight text-balance wrap-anywhere">
        {viewer
          ? `Welcome, ${viewer.name}`
          : creating
            ? "Create your account"
            : "Sign in to Kipivo"}
      </h1>
      {viewer ? (
        <div className="text-center">
          <p className="mt-2 text-sm text-secondary wrap-anywhere">{viewer.email}</p>
          <Button
            className="mt-7 px-5 text-sm"
            loading={pending}
            disabled={busy}
            onClick={signOut}
            matchField
          >
            Sign out
          </Button>
          {alert}
        </div>
      ) : (
        <>
          <form method="post" className="mt-8 grid gap-5" aria-busy={busy} onSubmit={authenticate}>
            {creating && (
              <TextField
                label="Name"
                name="name"
                autoComplete="name"
                maxLength={80}
                required
                disabled={busy}
              />
            )}
            <TextField
              label="Email"
              type="email"
              name="email"
              autoComplete="email"
              autoCapitalize="none"
              required
              disabled={busy}
            />
            <TextField
              key={action}
              label="Password"
              type="password"
              name="password"
              autoComplete={creating ? "new-password" : "current-password"}
              hint={creating ? "Use at least 8 characters." : undefined}
              minLength={creating ? 8 : undefined}
              maxLength={128}
              required
              disabled={busy}
            />
            {alert}
            <Button
              className="mt-1 text-sm"
              type="submit"
              loading={pending}
              disabled={busy}
              matchField
            >
              {action}
            </Button>
          </form>
          <p className="mt-5 text-center text-sm text-secondary">
            {creating ? "Already have an account?" : "New to Kipivo?"}{" "}
            <button
              type="button"
              className="cursor-pointer rounded-sm py-2 font-medium text-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-wait"
              disabled={busy}
              onClick={() => {
                setCreating(!creating);
                setError("");
              }}
            >
              {creating ? "Sign in" : "Create account"}
            </button>
          </p>
        </>
      )}
    </div>
  );
}
