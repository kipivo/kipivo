import { authClient } from "@kipivo/auth/client";
import type { AuthCapabilities, SocialProvider, Viewer } from "@kipivo/contract/api";
import { type AccountError, type ValidationError, useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon, TextField } from "@kipivo/ui";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type SubmitEvent } from "react";
import { api, callbackErrorKey, defaultCapabilities, providerLabelKey } from "./api.js";
import { DeviceApproval } from "./device-approval.js";
import { SocialIcon } from "./social-icon.js";

const socialProviders: readonly SocialProvider[] = ["google", "github"];

type Field = "name" | "email" | "password";
type FieldError = { field: Field; message: ValidationError };
type Mode = "signIn" | "signUp" | "magicLink" | "forgot";

interface AccountProps {
  deviceCode?: string;
  callbackError?: string;
  verified?: boolean;
  warning?: "signOutLocalOnly";
}

export function Account({ deviceCode, callbackError, verified, warning }: AccountProps) {
  const navigate = useNavigate();
  const t = useTranslations("common");
  const [viewer, setViewer] = useState<Viewer | null>();
  const [capabilities, setCapabilities] = useState<AuthCapabilities>(defaultCapabilities);
  const [mode, setMode] = useState<Mode>("signIn");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AccountError | null>(
    () => warning ?? callbackErrorKey(callbackError),
  );
  const [unconfiguredProvider, setUnconfiguredProvider] = useState<SocialProvider | null>(null);
  const [notice, setNotice] = useState<"magicLinkSent" | "forgotSent" | null>(null);
  const [invalid, setInvalid] = useState<FieldError | null>(null);
  const busy = pending || viewer === undefined;
  const creating = mode === "signUp";
  const callbackURL = deviceCode ? `/device?user_code=${deviceCode}` : "/console";

  useEffect(() => {
    setError(warning ?? callbackErrorKey(callbackError));
  }, [callbackError, warning]);

  useEffect(() => {
    if (!viewer || deviceCode) return;
    void navigate({
      to: "/console",
      search: {
        ...(callbackError ? { error: callbackError } : {}),
        ...(verified ? { verified: true } : {}),
      },
      replace: true,
    });
  }, [viewer, deviceCode, callbackError, verified, navigate]);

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
    setUnconfiguredProvider(null);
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
        ? await authClient.signUp.email({
            email,
            password,
            name,
            callbackURL: "/console?verified=1",
          })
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
    setError(null);
    setUnconfiguredProvider(null);
    setNotice(null);
    if (!capabilities.providers.includes(provider)) {
      setUnconfiguredProvider(provider);
      return;
    }
    setPending(true);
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
      <div
        role="status"
        className="web-card w-full max-w-[25rem] p-6 text-center text-sm text-secondary sm:p-8"
      >
        {t("console.loading")}
      </div>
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
    <p role="alert" className="text-center text-sm text-destructive">
      {t(`error.${error}`)}
    </p>
  );

  return (
    <div className="web-card w-full min-w-0 max-w-[25rem] p-6 sm:p-8">
      <div className="mx-auto grid size-13 place-items-center rounded-2xl border border-line bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
        <KipivoIcon size={32} />
      </div>
      <h1 className="mt-5 text-center text-[1.625rem] leading-tight font-semibold tracking-[-0.03em] text-balance wrap-anywhere">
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
        className="mt-7 grid gap-5"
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
                  className="cursor-pointer rounded-sm py-1 text-xs font-medium text-secondary underline-offset-4 hover:text-ink hover:underline outline-none focus-visible:text-ink focus-visible:underline"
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
            className="cursor-pointer rounded-sm py-1.5 text-sm font-medium text-secondary underline-offset-4 hover:text-ink hover:underline outline-none focus-visible:text-ink focus-visible:underline"
            disabled={busy}
            onClick={() => switchMode("magicLink")}
          >
            {t("auth.magicLink")}
          </button>
        </div>
      )}

      {(mode === "signIn" || mode === "signUp") && (
        <div className="mt-6 grid gap-3">
          <div className="flex items-center gap-3 text-xs text-secondary">
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
            <span>{t("auth.or")}</span>
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {socialProviders.map((provider) => {
              const label = t(providerLabelKey(provider));
              return (
                <button
                  key={provider}
                  type="button"
                  aria-label={t("auth.continueWith", { provider: label })}
                  className="btn-secondary min-h-10.5 w-full rounded-xl px-3.5 text-[13px] disabled:opacity-50"
                  disabled={busy}
                  onClick={() => void signInSocial(provider)}
                >
                  <SocialIcon provider={provider} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
          {unconfiguredProvider && (
            <p role="status" className="text-center text-xs text-secondary">
              {t("auth.providerUnconfigured", {
                provider: t(providerLabelKey(unconfiguredProvider)),
              })}
            </p>
          )}
        </div>
      )}

      <p className="mt-5 text-center text-sm text-secondary">
        {mode === "magicLink" || mode === "forgot" ? (
          <button
            type="button"
            className="cursor-pointer rounded-sm py-2 font-medium text-ink underline-offset-4 hover:underline outline-none focus-visible:text-ink focus-visible:underline disabled:cursor-wait"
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
              className="cursor-pointer rounded-sm py-2 font-medium text-ink underline-offset-4 hover:underline outline-none focus-visible:text-ink focus-visible:underline disabled:cursor-wait"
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
