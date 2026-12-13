import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Alert, Badge, Button, Card, CardContent, CardHeader, Switch } from "@kipivo/ui/web";
import type { WorkbenchProps } from "./use-workbench-events";
import type { BotDesk } from "@kipivo/protocol/domain";
type NativeStatus = { running: boolean; keepRunningOnWindowClose: boolean };
type Profile = Awaited<ReturnType<CoreRpcClient["providers"]["list"]>>[number];

function useWorkbenchHealth(rpc: CoreRpcClient) {
  const t = useTranslations();
  const [service, setService] = useState<NativeStatus>();
  const [runner, setRunner] = useState(false);
  const [login, setLogin] = useState<string>();
  const [applying, setApplying] = useState(false);
  const [loginError, setLoginError] = useState(false);
  async function setLoginItem(enabled?: boolean) {
    setApplying(true);
    setLoginError(false);
    try {
      const status = await invoke<string>("kipivo_login_item", { enabled: enabled ?? null });
      setLogin(status);
      if (enabled !== undefined && status === "unavailable") setLoginError(true);
    } catch {
      setLoginError(true);
    } finally {
      setApplying(false);
    }
  }
  const [shortcut, setShortcut] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>();
  const [tests, setTests] = useState<Record<string, "pass" | "bad" | "testing">>({});
  const [notice, setNotice] = useState<boolean>();
  useEffect(() => {
    void setLoginItem();
    void invoke<NativeStatus>("kipivo_daemon_status")
      .then(setService)
      .catch(() => {});
    void invoke<boolean>("kipivo_shortcut_available")
      .then(setShortcut)
      .catch(() => {});
    void rpc
      .health()
      .then((r) => setRunner(r.runnerConnected))
      .catch(() => {});
    void rpc.providers
      .list()
      .then(setProfiles)
      .catch(() => setProfiles([]));
  }, [rpc]);
  async function test(name: string) {
    setTests((prev) => ({ ...prev, [name]: "testing" }));
    const ok = await rpc.providers
      .test({ profileName: name })
      .then((v) => v.ok)
      .catch(() => false);
    setTests((prev) => ({ ...prev, [name]: ok ? "pass" : "bad" }));
  }
  async function notify() {
    try {
      if (
        typeof Notification === "undefined" ||
        (await Notification.requestPermission()) !== "granted"
      )
        throw Error();
      if ("__TAURI_INTERNALS__" in window)
        await invoke("plugin:notification|notify", { options: { title: t("desk.notice") } });
      else new Notification(t("desk.notice"));
      setNotice(true);
    } catch {
      setNotice(false);
    }
  }

  return {
    service,
    setService,
    runner,
    login,
    applying,
    loginError,
    setLoginItem,
    shortcut,
    profiles,
    tests,
    notice,
    test,
    notify,
  };
}
export function Health({
  data,
  rpc,
  onSettings,
  onOpen,
}: Pick<WorkbenchProps, "rpc" | "onOpen" | "onSettings"> & { data?: BotDesk }) {
  const t = useTranslations();

  const {
    service,
    setService,
    runner,
    login,
    applying,
    loginError,
    setLoginItem,
    shortcut,
    profiles,
    tests,
    notice,
    test,
    notify,
  } = useWorkbenchHealth(rpc);
  function line(label: string, ok: boolean, other?: ReactNode, reason?: string) {
    return (
      <div className="flex min-h-11 flex-wrap items-center gap-2.5 border-b border-border/60 py-2.5 last:border-b-0">
        <span className="min-w-0 flex-1 break-words text-sm text-foreground">{label}</span>
        <Badge tone={ok ? "success" : "neutral"} dot>
          {ok ? t("desk.ready") : (reason ?? t("desk.issue"))}
        </Badge>
        {other}
      </div>
    );
  }
  const shortcutLabel = navigator.platform.includes("Mac") ? "⌘ ⇧ Space" : "Ctrl Shift Space";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="lg:col-span-2">
        <CardHeader title={t("desk.health")} />
        <CardContent>
          {line(t("desk.service"), !!data && !!service?.running)}
          {line(t("desk.runner"), runner)}
          {line(t("desk.background"), !!data?.background)}
          {login &&
            login !== "unsupported" &&
            line(
              t("preview.autostart"),
              login === "enabled",
              <Switch
                size="sm"
                aria-label={t("preview.autostart")}
                checked={login === "enabled" || login === "approval"}
                disabled={applying}
                onChange={(e) => void setLoginItem(e.target.checked)}
              />,
              login === "approval"
                ? t("preview.loginApproval")
                : login === "off"
                  ? t("preview.off")
                  : t("preview.loginUnavailable"),
            )}
          {loginError && (
            <Alert tone="error" className="my-2 text-xs">
              {t("preview.loginError")}
            </Alert>
          )}
          {line(
            t("desk.keep"),
            !!service?.keepRunningOnWindowClose,
            <Switch
              size="sm"
              aria-label={t("desk.keep")}
              checked={!!service?.keepRunningOnWindowClose}
              disabled={!service}
              onChange={(e) => {
                const keepAlive = e.target.checked;
                void invoke("kipivo_set_keep_alive", { keepAlive })
                  .then(() =>
                    setService((prev) => prev && { ...prev, keepRunningOnWindowClose: keepAlive }),
                  )
                  .catch(() => {});
              }}
            />,
          )}
          {line(
            t("desk.shortcut") + " · " + shortcutLabel,
            shortcut,
            undefined,
            t("desk.shortcutMissing"),
          )}
          {line(
            t("desk.notices"),
            notice ??
              (typeof Notification !== "undefined" && Notification.permission === "granted"),
            <Button size="sm" variant="secondary" onClick={() => void notify()}>
              {t("desk.testNotice")}
            </Button>,
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader
          title={t("desk.models")}
          description={t("desk.testHint")}
          action={
            <Button variant="secondary" size="sm" onClick={onSettings}>
              {t("cockpit.settings")}
            </Button>
          }
        />
        <CardContent>
          {!profiles && <p className="py-3 text-xs text-muted-foreground">{t("bot.wait")}</p>}
          {profiles?.map((p) => (
            <div key={p.name}>
              {line(
                p.name + " · " + p.provider + " / " + p.modelId,
                p.hasApiKey,
                <>
                  {tests[p.name] && (
                    <Badge
                      size="sm"
                      role="status"
                      tone={
                        tests[p.name] === "pass"
                          ? "success"
                          : tests[p.name] === "bad"
                            ? "danger"
                            : "info"
                      }
                    >
                      {t(`desk.${tests[p.name]!}`)}
                    </Badge>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!p.hasApiKey || tests[p.name] === "testing"}
                    onClick={() => void test(p.name)}
                  >
                    {t("desk.check")}
                  </Button>
                </>,
                t("desk.keyMissing"),
              )}
            </div>
          ))}
          {profiles &&
            data?.bots
              .filter((b) => !profiles.some((p) => b.modelProfile === p.name))
              .map((b) => (
                <div key={b.botId}>
                  {line(b.name + " · " + b.modelProfile, false, undefined, t("desk.modelMissing"))}
                </div>
              ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader title={t("desk.folder")} />
        <CardContent>
          {!data?.bots.some((b) => b.folders.length > 0) && (
            <p className="py-3 text-xs text-muted-foreground">{t("desk.emptyFolders")}</p>
          )}
          {data?.bots.flatMap((b) =>
            b.folders.map((f) => (
              <div key={b.botId + f.id}>
                {line(
                  b.name + " / " + f.name,
                  f.valid,
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      onOpen({
                        id: crypto.randomUUID(),
                        botId: b.botId,
                        workspaceId: b.workspaceId,
                        projectId: f.id,
                        tab: "folders",
                      })
                    }
                  >
                    {t("desk.fix")}
                  </Button>,
                  t("desk.folderMissing"),
                )}
              </div>
            )),
          )}
        </CardContent>
      </Card>
    </div>
  );
}
