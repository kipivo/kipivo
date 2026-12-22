import { authClient } from "@kipivo/auth/client";
import type { AuthCapabilities, SocialProvider, Viewer } from "@kipivo/contract/api";
import { type AccountError, type ValidationError, useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon, TextField } from "@kipivo/ui";
import { useEffect, useState, type SubmitEvent } from "react";
import { AccountSettings } from "./account-settings.js";
import { api, callbackErrorKey, defaultCapabilities, providerLabelKey } from "./api.js";
import { DeviceApproval } from "./device-approval.js";

type Field = "name" | "email" | "password";
type FieldError = { field: Field; message: ValidationError };
type Mode = "signIn" | "signUp" | "magicLink" | "forgot";

interface AccountProps {
  deviceCode?: string;
  callbackError?: string;
  verified?: boolean;
}

export function Account({ deviceCode, callbackError, verified }: AccountProps) {
  const t = useTranslations("common");
  const [viewer, setViewer] = useState<Viewer | null>();
  const [capabilities, setCapabilities] = useState<AuthCapabilities>(defaultCapabilities);
  const [mode, setMode] = useState<Mode>("signIn");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AccountError | null>(() => callbackErrorKey(callbackError));
  const [notice, setNotice] = useState<"magicLinkSent" | "forgotSent" | null>(null);
  const [invalid, setInvalid] = useState<FieldError | null>(null);
  const busy = pending || viewer === undefined;
  const creating = mode === "signUp";
  const callbackURL = deviceCode ? `/device?user_code=${deviceCode}` : "/";

  useEffect(() => {
    setError(callbackErrorKey(callbackError));
  }, [callbackError]);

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
    void api.authCapabilities(undefined, { signal: controller.signal }).then(
      (next) => setCapabilities(next),
      () => {},
    );
    return () => controller.abort();
  }, []);

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setNotice(null);
    setInvalid(null);
  }

  async function authenticate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get("email") ?? "").trim();
    const password = String(fields.get("password") ?? "");
    const name = String(fields.get("name") ?? "").trim();
    function rejectField(field: Field, message: ValidationError) {
      setError(null);
      setNotice(null);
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
    if (mode === "signIn" || mode === "signUp") {
      if (!password) return rejectField("password", "passwordRequired");
      if (creating && password.length < 8) return rejectField("password", "passwordShort");
    }
    setInvalid(null);
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "magicLink") {
        const result = await authClient.signIn.magicLink({
          email,
          callbackURL,
          errorCallbackURL: callbackURL,
        });
        if (result.error) {
          if (result.error.status >= 500) setError("unavailable");
          else if (result.error.status === 429) setError("tooManyAttempts");
          else setError("magicLink");
          return;
        }
        setNotice("magicLinkSent");
        return;
      }

      if (mode === "forgot") {
        const result = await authClient.requestPasswordReset({
          email,
          redirectTo: "/reset-password",
        });
        if (result.error) {
          if (result.error.status >= 500) setError("unavailable");
          else if (result.error.status === 429) setError("tooManyAttempts");
          else setError("resetRequest");
          return;
        }
        setNotice("forgotSent");
        return;
      }

      const result = creating
        ? await authClient.signUp.email({ email, password, name, callbackURL: "/?verified=1" })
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
      setMode("signIn");
    } catch {
      setError("unavailable");
    } finally {
      setPending(false);
    }
  }

  async function signInSocial(provider: SocialProvider) {
    if (busy) return;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const result = await authClient.signIn.social({
        provider,
        callbackURL,
        errorCallbackURL: callbackURL,
      });
      if (result.error) {
        setError(result.error.status >= 500 ? "unavailable" : "socialStart");
      }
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

  if (deviceCode && viewer) return <DeviceApproval code={deviceCode} email={viewer.email} />;
  if (viewer) {
    return (
      <AccountSettings
        viewer={viewer}
        capabilities={capabilities}
        callbackError={callbackError}
        verified={verified}
        onViewerChange={setViewer}
        onSignedOut={(warning) => {
          setError(warning ?? null);
          setViewer(null);
          setMode("signIn");
        }}
      />
    );
  }

  const heading =
    mode === "signUp"
      ? t("createHeading")
      : mode === "magicLink"
        ? t("auth.magicLinkHeading")
        : mode === "forgot"
          ? t("auth.forgotHeading")
          : t("signInHeading");
  const action =
    mode === "signUp"
      ? t("createAccount")
      : mode === "magicLink"
        ? t("auth.magicLinkSend")
        : mode === "forgot"
          ? t("auth.forgotSend")
          : t("signIn");
  const alert = error && (
    <p role="alert" className="text-center text-sm text-accent">
      {t(`error.${error}`)}
    </p>
  );

  return (
    <div className="w-full min-w-0 max-w-[22rem]">
      <KipivoIcon size={84} className="mx-auto" />
      <h1 className="mt-4 text-center text-[1.875rem] leading-tight font-semibold tracking-tight text-balance wrap-anywhere">
        {heading}
      </h1>
      {deviceCode && (
        <p className="mt-3 text-center text-sm text-secondary">{t("device.signIn")}</p>
      )}
      {mode === "magicLink" && (
        <p className="mt-3 text-center text-sm text-secondary">{t("auth.magicLinkHint")}</p>
      )}
      {mode === "forgot" && (
        <p className="mt-3 text-center text-sm text-secondary">{t("auth.forgotHint")}</p>
      )}

      <form
        method="post"
        noValidate
        className="mt-8 grid gap-5"
        aria-busy={busy}
        onSubmit={authenticate}
      >
        {creating && (
          <TextField label={t("name")} {...fieldProps("name")} autoComplete="name" maxLength={80} />
        )}
        <TextField
          label={t("email")}
          type="email"
          {...fieldProps("email")}
          autoComplete="email"
          autoCapitalize="none"
        />
        {(mode === "signIn" || mode === "signUp") && (
          <div className="grid gap-1.5">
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
            {mode === "signIn" && capabilities.email && (
              <div className="flex justify-end">
                <button
                  type="button"
                  className="cursor-pointer rounded-sm py-1 text-xs font-medium text-secondary underline-offset-4 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  disabled={busy}
                  onClick={() => switchMode("forgot")}
                >
                  {t("auth.forgotPassword")}
                </button>
              </div>
            )}
          </div>
        )}
        {alert}
        {notice && (
          <p role="status" className="text-center text-sm text-secondary">
            {t(`auth.${notice}`)}
          </p>
        )}
        <Button className="mt-1 text-sm" type="submit" loading={pending} disabled={busy} matchField>
          {action}
        </Button>
      </form>

      {mode === "signIn" && capabilities.email && (
        <div className="mt-3 text-center">
          <button
            type="button"
            className="cursor-pointer rounded-sm py-1.5 text-sm font-medium text-secondary underline-offset-4 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            disabled={busy}
            onClick={() => switchMode("magicLink")}
          >
            {t("auth.magicLink")}
          </button>
        </div>
      )}

      {(mode === "signIn" || mode === "signUp") && capabilities.providers.length > 0 && (
        <div className="mt-6 grid gap-3">
          <p className="text-center text-xs text-secondary">{t("auth.or")}</p>
          {capabilities.providers.map((provider) => (
            <button
              key={provider}
              type="button"
              className="cursor-pointer rounded-xl border border-line bg-surface py-2.5 text-sm font-medium hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
              disabled={busy}
              onClick={() => void signInSocial(provider)}
            >
              {t("auth.continueWith", { provider: t(providerLabelKey(provider)) })}
            </button>
          ))}
        </div>
      )}

      <p className="mt-5 text-center text-sm text-secondary">
        {mode === "magicLink" || mode === "forgot" ? (
          <button
            type="button"
            className="cursor-pointer rounded-sm py-2 font-medium text-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-wait"
            disabled={busy}
            onClick={() => switchMode("signIn")}
          >
            {t(mode === "magicLink" ? "auth.usePassword" : "auth.backToSignIn")}
          </button>
        ) : (
          <>
            {creating ? t("existingAccount") : t("newAccount")}{" "}
            <button
              type="button"
              className="cursor-pointer rounded-sm py-2 font-medium text-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-wait"
              disabled={busy}
              onClick={() => switchMode(creating ? "signIn" : "signUp")}
            >
              {creating ? t("signIn") : t("createAccount")}
            </button>
          </>
        )}
      </p>
    </div>
  );
}
