import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

const actions = {
  open: "bot.browserOpen",
  read: "bot.browserRead",
  screenshot: "bot.browserScreenshot",
  click: "bot.browserClick",
  fill: "bot.browserFill",
  takeover: "bot.browserFocus",
  pause: "bot.browserPause",
  resume: "bot.browserResume",
  close: "bot.browserClose",
  clear: "bot.browserClear",
} as const;
type Action = keyof typeof actions;
type Preview = {
  action: Action;
  digest: string;
  url?: string;
  selector?: string;
  target?: string;
  value?: string;
};
type Result = {
  preview?: Preview;
  paused?: boolean;
  closed?: boolean;
  url?: string;
  text?: string;
  controls?: { selector: string; label: string }[];
  screenshotBase64?: string;
};
const field = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm";

function Capture({ bytes, label }: { bytes: string; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    const data = Uint8Array.from(atob(bytes), (s) => s.charCodeAt(0));
    void createImageBitmap(new Blob([data], { type: "image/jpeg" })).then((image) => {
      const element = canvas.current;
      if (active && element) {
        element.width = image.width;
        element.height = image.height;
        element.getContext("2d")?.drawImage(image, 0, 0);
      }
      image.close();
    });
    return () => {
      active = false;
    };
  }, [bytes]);
  return (
    <canvas className="w-full rounded-md border border-border" ref={canvas} aria-label={label} />
  );
}

export function BotBrowser({
  userId,
  botId,
  initialUrl = "",
  onExcerpt,
}: {
  userId: string;
  botId: string;
  initialUrl?: string;
  onExcerpt?: (text: string) => void;
}) {
  const t = useTranslations();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [url, setUrl] = useState(initialUrl);
  const [selector, setSelector] = useState("");
  const [value, setValue] = useState("");
  const [result, setResult] = useState<Result>();
  const [excerpt, setExcerpt] = useState("");
  const preview = result?.preview;
  async function run(action: Action, approved?: Preview) {
    setBusy(true);
    setError(false);
    setExcerpt("");
    setResult(undefined);
    const request = {
      userId,
      botId,
      action,
      ...(action === "open" ? { url } : {}),
      ...(action === "click" || action === "fill" ? { selector } : {}),
      ...(action === "fill" ? { value } : {}),
      ...(approved ? { approvalDigest: approved.digest } : {}),
    };
    try {
      const response = await invoke<Result>("kipivo_bot_browser", { request });
      setResult(response);
      if (approved && action === "fill") setValue("");
      if (response.closed) {
        setSelector("");
        setUrl("");
        setValue("");
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  function button(action: Action, disabled = false) {
    return (
      <Button
        key={action}
        type="button"
        variant={action === "open" ? "primary" : "secondary"}
        disabled={busy || disabled}
        onClick={() => void run(action)}
      >
        {t(actions[action])}
      </Button>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 overflow-auto p-6 text-sm">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{t("bot.browser")}</h2>
        <p className="text-muted-foreground">{t("bot.browserHelp")}</p>
      </div>
      {preview ? (
        <section className="space-y-3 rounded-md border border-border p-4" aria-live="polite">
          <h3 className="font-medium">
            {t("bot.browserReview")} · {t(actions[preview.action])}
          </h3>
          {[
            preview.url,
            preview.selector,
            preview.target,
            preview.value === undefined ? undefined : JSON.stringify(preview.value),
          ].map((content, index) =>
            content !== undefined ? (
              <pre
                key={index}
                dir="ltr"
                className="whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs"
              >
                {content}
              </pre>
            ) : null,
          )}
          {preview.action === "clear" && <p>{t("bot.browserConfirm")}</p>}
          {(preview.action === "click" || preview.action === "fill") && (
            <p>{t("bot.browserRisk")}</p>
          )}
          <div className="flex gap-2">
            <Button onClick={() => void run(preview.action, preview)}>
              {t("bot.browserAllow")}
            </Button>
            <Button variant="secondary" onClick={() => setResult(undefined)}>
              {t("common.cancel")}
            </Button>
          </div>
        </section>
      ) : (
        <>
          <fieldset disabled={busy} className="space-y-3">
            <div className="flex gap-2">
              <input
                type="url"
                className={field}
                aria-label={t("bot.address")}
                autoComplete="off"
                placeholder="https://"
                maxLength={2048}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              {button("open", !url)}
            </div>
            <div className="flex flex-wrap gap-2">
              {button("read")}
              {button("screenshot")}
              {button("takeover")}
              {button("pause")}
              {button("resume")}
            </div>
            <div className="flex gap-2">
              <input
                className={field}
                autoComplete="off"
                placeholder={t("bot.browserSelector")}
                aria-label={t("bot.browserSelector")}
                maxLength={300}
                value={selector}
                onChange={(e) => setSelector(e.target.value)}
              />
              {button("click", !selector.trim())}
            </div>
            <div className="flex gap-2">
              <input
                className={field}
                autoComplete="off"
                placeholder={t("bot.browserValue")}
                aria-label={t("bot.browserValue")}
                maxLength={2000}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              {button("fill", !selector.trim())}
            </div>
            <p className="text-xs text-muted-foreground">{t("bot.browserRisk")}</p>
            <div className="flex flex-wrap gap-2">
              {button("close")}
              {button("clear")}
            </div>
          </fieldset>
          {error && (
            <p role="alert" className="text-destructive">
              {t("bot.browserError")}
            </p>
          )}
          {result && (
            <p role="status" className="break-all text-muted-foreground">
              {t(result.paused ? "bot.browserPaused" : "bot.browserDone")} {result.url}
            </p>
          )}
          {!!result?.controls?.length && (
            <div className="space-y-2">
              <p className="text-muted-foreground">{t("bot.browserControls")}</p>
              <div className="flex flex-wrap gap-2">
                {result.controls.map((control) => (
                  <button
                    key={control.selector}
                    type="button"
                    className="max-w-full truncate rounded-md border border-border px-2 py-1 text-left text-xs hover:bg-muted"
                    title={control.selector}
                    onClick={() => setSelector(control.selector)}
                  >
                    {control.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {result?.text && (
            <section className="space-y-2">
              <pre className="whitespace-pre-wrap break-all rounded-md border border-border p-3 text-xs">
                {result.text}
              </pre>
              {onExcerpt &&
                (excerpt ? (
                  <>
                    <textarea
                      aria-label={t("preview.excerpt")}
                      className={field}
                      rows={5}
                      maxLength={7000}
                      value={excerpt}
                      onChange={(e) => setExcerpt(e.target.value)}
                    />
                    <p>{t("preview.excerptHelp")}</p>
                    <Button disabled={!excerpt.trim()} onClick={() => onExcerpt(excerpt)}>
                      {t("preview.toDraft")}
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="secondary"
                    onClick={() => setExcerpt(result.text!.slice(0, 7000))}
                  >
                    {t("preview.excerpt")}
                  </Button>
                ))}
            </section>
          )}
          {result?.screenshotBase64 && (
            <Capture bytes={result.screenshotBase64} label={t("bot.browserScreenshot")} />
          )}
        </>
      )}
    </div>
  );
}
