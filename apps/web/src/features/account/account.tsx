import { authClient } from "@kipivo/auth/client";
import type { ApiClient, Viewer } from "@kipivo/contract/api";
import { type AccountError, type ValidationError, useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon, TextField } from "@kipivo/ui";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { useEffect, useState, type SubmitEvent } from "react";

const api = createORPCClient<ApiClient>(new RPCLink({ url: "/api/rpc" }));

type Field = "name" | "email" | "password";
type FieldError = { field: Field; message: ValidationError };

export function Account() {
  const t = useTranslations("common");
  const [viewer, setViewer] = useState<Viewer | null>();
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AccountError | null>(null);
  const [invalid, setInvalid] = useState<FieldError | null>(null);
  const busy = pending || viewer === undefined;

  useEffect(() => {
    const controller = new AbortController();
    void api.me(undefined, { signal: controller.signal }).then(
      (current) => setViewer(current),
      () => {
        if (controller.signal.aborted) return;
        setError("unavailable");
        setViewer(null);
      },
    );
    return () => controller.abort();
  }, []);

  async function authenticate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get("email")).trim();
    const password = String(fields.get("password"));
    const name = String(fields.get("name") ?? "").trim();
    function rejectField(field: Field, message: ValidationError) {
      setError(null);
      setInvalid({ field, message });
      const control = form.elements.namedItem(field);
      if (control instanceof HTMLInputElement) control.focus();
    }
    // Keep the browser's email grammar while presenting errors in the app's language.
    if (creating && !name) return rejectField("name", "nameRequired");
    if (!email) return rejectField("email", "emailRequired");
    const address = form.elements.namedItem("email");
    if (address instanceof HTMLInputElement && address.validity.typeMismatch) {
      return rejectField("email", "emailInvalid");
    }
    if (!password) return rejectField("password", "passwordRequired");
    if (creating && password.length < 8) return rejectField("password", "passwordShort");
    setInvalid(null);
    setPending(true);
    setError(null);
    try {
      const result = creating
        ? await authClient.signUp.email({ email, password, name })
        : await authClient.signIn.email({ email, password });
      if (result.error) {
        if (result.error.status >= 500) setError("unavailable");
        else if (result.error.status === 429) setError("tooManyAttempts");
        else setError(creating ? "createAccount" : "credentials");
        return;
      }
      const current = await api.me();
      if (!current) {
        setError("session");
        return;
      }
      setViewer(current);
      setCreating(false);
    } catch {
      setError("unavailable");
    } finally {
      setPending(false);
    }
  }

  function fieldProps(name: Field) {
    return {
      name,
      required: true,
      disabled: busy,
      error: invalid?.field === name ? t(`validation.${invalid.message}`) : undefined,
      onChange: () => {
        if (invalid?.field === name) setInvalid(null);
      },
    };
  }

  async function signOut() {
    setPending(true);
    setError(null);
    try {
      const result = await authClient.signOut();
      if (result.error) setError("signOut");
      else setViewer(null);
    } catch {
      setError("unavailable");
    } finally {
      setPending(false);
    }
  }

  const action = creating ? t("createAccount") : t("signIn");
  const alert = error && (
    <p role="alert" className="text-center text-sm text-accent">
      {t(`error.${error}`)}
    </p>
  );
  return (
    <div className="w-full min-w-0 max-w-[22rem]">
      <KipivoIcon size={84} className="mx-auto" />
      <h1 className="mt-4 text-center text-[1.875rem] leading-tight font-semibold tracking-tight text-balance wrap-anywhere">
        {viewer
          ? t("welcome", { name: viewer.name })
          : creating
            ? t("createHeading")
            : t("signInHeading")}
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
            {t("signOut")}
          </Button>
          {alert}
        </div>
      ) : (
        <>
          <form
            method="post"
            noValidate
            className="mt-8 grid gap-5"
            aria-busy={busy}
            onSubmit={authenticate}
          >
            {creating && (
              <TextField
                label={t("name")}
                {...fieldProps("name")}
                autoComplete="name"
                maxLength={80}
              />
            )}
            <TextField
              label={t("email")}
              type="email"
              {...fieldProps("email")}
              autoComplete="email"
              autoCapitalize="none"
            />
            <TextField
              key={creating ? "new-password" : "current-password"}
              label={t("password")}
              type="password"
              {...fieldProps("password")}
              autoComplete={creating ? "new-password" : "current-password"}
              hint={creating ? t("passwordHint") : undefined}
              minLength={creating ? 8 : undefined}
              maxLength={128}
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
            {creating ? t("existingAccount") : t("newAccount")}{" "}
            <button
              type="button"
              className="cursor-pointer rounded-sm py-2 font-medium text-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-wait"
              disabled={busy}
              onClick={() => {
                setCreating(!creating);
                setError(null);
                setInvalid(null);
              }}
            >
              {creating ? t("signIn") : t("createAccount")}
            </button>
          </p>
        </>
      )}
    </div>
  );
}
