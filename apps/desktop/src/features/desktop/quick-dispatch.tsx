import { ConsoleProvider, QuickDispatch } from "@kipivo/blocks";
import { useLocale } from "@kipivo/i18n";
import { translate } from "@kipivo/i18n/copy";
import { promptLink, type PromptLink } from "@kipivo/protocol";
import { Button, Input, Notice } from "@kipivo/ui";
import { useEffect, useState } from "react";
import { useConsoleNavigation } from "../../router";
import { DesktopSignIn, useDesktopSession } from "./session";

export function DesktopDispatchWindow() {
  const locale = useLocale();
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  const { host } = useDesktopSession();
  const navigation = useConsoleNavigation();
  const [shortcut, setShortcut] = useState("");
  const [draft, setDraft] = useState<{ link?: PromptLink; invalid?: boolean; version: number }>({
    version: 0,
  });
  const [error, setError] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!host) return;
    let active = true;
    let cleanup: (() => void) | undefined;
    void Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/event")])
      .then(async ([{ invoke }, { listen }]) => {
        const take = async () => {
          const value = await invoke<unknown>("desktop_take_dispatch_draft");
          if (!value || !active) return;
          const { workspace, ...params } = value as Record<string, unknown>;
          const parsed = promptLink.safeParse({
            ...params,
            ...(typeof workspace === "string" && { workspace }),
          });
          setDraft((current) => ({
            link: parsed.data,
            invalid: !parsed.success,
            version: current.version + 1,
          }));
        };
        cleanup = await listen(
          "desktop-dispatch-draft",
          () => void take().catch(() => active && setError(true)),
        );
        if (!active) return cleanup();
        await take();
        const value = await invoke<string>("desktop_dispatch_shortcut");
        if (active) setShortcut(value);
      })
      .catch(() => active && setError(true));
    return () => {
      active = false;
      cleanup?.();
    };
  }, [host]);
  const dispatchHost = host && {
    ...host,
    capabilities: {
      ...host.capabilities,
      readDispatchClipboard: navigator.clipboard && (() => navigator.clipboard.readText()),
      captureDispatchScreenshot: /Mac/.test(navigator.platform)
        ? async () => {
            const [{ invoke }, { getCurrentWebviewWindow }] = await Promise.all([
              import("@tauri-apps/api/core"),
              import("@tauri-apps/api/webviewWindow"),
            ]);
            if (getCurrentWebviewWindow().label !== "dispatch") return null;
            const bytes = await invoke<number[] | null>("desktop_capture_screenshot");
            return bytes
              ? new File([Uint8Array.from(bytes)], "screenshot.png", { type: "image/png" })
              : null;
          }
        : undefined,
    },
  };
  async function close() {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("desktop_close_dispatch");
    } catch {
      setError(true);
    }
  }
  function done() {
    setDraft((current) => ({ version: current.version + 1 }));
    void close();
  }
  return (
    <main
      id="main"
      className="grid gap-3 p-4"
      onKeyDown={(event) => {
        if (event.key === "Escape") void close();
      }}
    >
      <header
        data-tauri-drag-region
        className="flex items-center justify-between gap-2 border-b border-border pb-2"
      >
        <h1 className="text-lg font-semibold">{t("command.dispatch")}</h1>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setEditing((value) => !value)}>
            {t("spotlight.shortcut")}
          </Button>
          <Button size="sm" onClick={() => void close()}>
            {t("spotlight.close")}
          </Button>
        </div>
      </header>
      {editing && (
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void import("@tauri-apps/api/core")
              .then(({ invoke }) =>
                invoke<string>("desktop_dispatch_shortcut", { value: shortcut.trim() }),
              )
              .then(
                (value) => {
                  setShortcut(value);
                  setEditing(false);
                  setError(false);
                },
                () => setError(true),
              );
          }}
        >
          <label className="grid grow gap-1 text-sm">
            {t("spotlight.shortcut")}
            <Input
              value={shortcut}
              onChange={(event) => setShortcut(event.target.value)}
              required
            />
          </label>
          <Button type="submit" size="sm">
            {t("spotlight.saveShortcut")}
          </Button>
        </form>
      )}
      {error && <Notice>{t("spotlight.failed")}</Notice>}
      {!host ? (
        <DesktopSignIn />
      ) : draft.invalid ? (
        <Notice>{t("promptLink.invalid")}</Notice>
      ) : (
        <ConsoleProvider host={dispatchHost!} navigation={navigation}>
          <QuickDispatch key={draft.version} link={draft.link} done={done} />
        </ConsoleProvider>
      )}
    </main>
  );
}
