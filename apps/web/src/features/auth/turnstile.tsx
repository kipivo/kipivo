import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useEffect, useRef, useState } from "react";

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
