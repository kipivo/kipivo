import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button } from "@kipivo/ui";
import { useEffect, useRef, useState } from "react";
import { authRequest } from "./auth";

export async function signInWithPasskey() {
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const optionsJSON = await authRequest("passkey/generate-authenticate-options");
  const response = await startAuthentication({ optionsJSON });
  await authRequest("passkey/verify-authentication", { response });
}

export function BrowserFactorChallenge({ redirectTo }: { redirectTo?: string } = {}) {
  const locale = useLocale();
  const options = { locale };
  const [recovery, setRecovery] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setPending(true);
        setFailed(false);
        const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
        void authRequest(recovery ? "two-factor/verify-backup-code" : "two-factor/verify-totp", {
          code,
        }).then(
          () => {
            if (redirectTo) window.location.assign(redirectTo);
            else window.location.reload();
          },
          () => {
            setPending(false);
            setFailed(true);
          },
        );
      }}
    >
      <h3 className="font-medium">{m.authFactorTitle({}, options)}</h3>
      <label className="grid gap-1 text-sm">
        {recovery ? m.authFactorRecoveryCode({}, options) : m.authFactorCode({}, options)}
        <input
          key={String(recovery)}
          name="code"
          maxLength={32}
          required
          inputMode={recovery ? "text" : "numeric"}
          autoComplete="one-time-code"
          className="h-control-md rounded-control border border-border bg-background px-3"
        />
      </label>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {m.authFactorInvalid({}, options)}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={pending}>
        {m.authFactorVerify({}, options)}
      </Button>
      <Button disabled={pending} onClick={() => setRecovery(!recovery)}>
        {recovery
          ? m.authFactorUseAuthenticator({}, options)
          : m.authFactorUseRecovery({}, options)}
      </Button>
    </form>
  );
}

type Turnstile = {
  render(
    node: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ): string;
  remove(id: string): void;
};
type TurnstileWindow = Window & { turnstile?: Turnstile };
let widgetScript: Promise<Turnstile> | undefined;

function loadTurnstile() {
  const browser = window as TurnstileWindow;
  if (browser.turnstile) return Promise.resolve(browser.turnstile);
  return (widgetScript ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = () => (browser.turnstile ? resolve(browser.turnstile) : reject());
    script.onerror = reject;
    document.head.append(script);
  }).catch((error) => {
    widgetScript = undefined;
    throw error;
  }));
}

export function TurnstileWidget({
  siteKey,
  onToken,
}: {
  siteKey: string;
  onToken: (token: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const locale = useLocale();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let cleanup: (() => void) | undefined;
    void loadTurnstile()
      .then((widget) => {
        if (!active || !ref.current) return;
        const id = widget.render(ref.current, {
          sitekey: siteKey,
          action: "kipivo_auth",
          callback: onToken,
          "expired-callback": () => onToken(""),
          "error-callback": () => {
            onToken("");
            setFailed(true);
          },
        });
        cleanup = () => widget.remove(id);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      cleanup?.();
    };
  }, [onToken, siteKey]);
  return (
    <>
      <div ref={ref} />
      {failed && (
        <p className="text-sm text-destructive" role="alert">
          {m.authCaptchaFailed({}, { locale })}
        </p>
      )}
    </>
  );
}
