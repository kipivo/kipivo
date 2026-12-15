import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import type { Theme } from "@kipivo/ui";
import { toast } from "@kipivo/ui/toast";
import { Desktop, events } from "../../mygo.gen";
import { desktopDev } from "../../lib/dev-storage";
import { THEME_SELECTED, readStoredTheme, selectTheme } from "../../theme";
import { PreferencePanel } from "../auth/preference-panel";
import { useSession } from "../auth/session-gate";

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "system", label: "跟随系统" },
  { value: "dark", label: "深色" },
];

export function PreferencesSettingsContent() {
  const { native, user, apiUrl, expire } = useSession();
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme());
  const [openAtLogin, setOpenAtLogin] = useState<boolean | null>(null);
  const [updatingLaunch, setUpdatingLaunch] = useState(false);

  useEffect(() => {
    const onSelect = (event: Event) => setTheme((event as CustomEvent<Theme>).detail);
    window.addEventListener(THEME_SELECTED, onSelect);
    return () => window.removeEventListener(THEME_SELECTED, onSelect);
  }, []);

  useEffect(() => {
    if (desktopDev || !isMyGo() || updatingLaunch) return;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void Desktop.openAtLogin().then(
        (enabled) => {
          if (request === revision) setOpenAtLogin(enabled);
        },
        () => {
          if (request === revision) setOpenAtLogin(null);
        },
      );
    };
    const off = events.desktopOpenAtLogin.on((enabled) => {
      revision++;
      setOpenAtLogin(enabled);
    });
    window.addEventListener("focus", refresh);
    refresh();
    return () => {
      revision++;
      off();
      window.removeEventListener("focus", refresh);
    };
  }, [updatingLaunch]);

  async function toggleOpenAtLogin() {
    if (updatingLaunch || openAtLogin === null) return;
    const next = !openAtLogin;
    setUpdatingLaunch(true);
    try {
      const applied = await Desktop.setOpenAtLogin(next);
      setOpenAtLogin(applied);
      toast.success(applied ? "已开启登录时自动启动" : "已关闭登录时自动启动", {
        id: "open-at-login",
      });
    } catch {
      toast.error("更新自启动设置失败，请稍后重试", { id: "open-at-login" });
    } finally {
      setUpdatingLaunch(false);
    }
  }

  return (
    <div className="space-y-6">
      <section aria-label="外观" className="space-y-2.5">
        <h3 className="text-xs font-medium text-secondary">外观</h3>
        <div className="divide-y divide-line rounded-xl border border-line bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink">界面主题</p>
              <p className="mt-0.5 text-[11px] text-secondary">选择浅色、深色或自动跟随系统外观</p>
            </div>
            <fieldset
              aria-label="界面主题"
              className="inline-flex rounded-lg border border-line bg-canvas p-0.5 text-xs"
            >
              {THEME_OPTIONS.map((option) => {
                const active = theme === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectTheme(option.value)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      active ? "bg-surface text-ink shadow-picker" : "text-secondary hover:text-ink"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>
      </section>

      {!desktopDev && isMyGo() && (
        <section aria-label="桌面应用" className="space-y-2.5">
          <h3 className="text-xs font-medium text-secondary">桌面应用</h3>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-ink">登录时自动启动</p>
                <p className="mt-0.5 text-[11px] text-secondary">
                  系统登录时在后台静默启动，保持定时任务正常运行
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!!openAtLogin}
                aria-label="登录时自动启动"
                disabled={updatingLaunch || openAtLogin === null}
                onClick={() => void toggleOpenAtLogin()}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
                  openAtLogin
                    ? "border-ink bg-ink"
                    : "border-line bg-canvas hover:border-secondary/40"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-block size-3.5 rounded-full transition-transform ${
                    openAtLogin ? "translate-x-4 bg-canvas" : "translate-x-0.5 bg-secondary/70"
                  }`}
                />
              </button>
            </div>
          </div>
        </section>
      )}

      {user && (
        <section aria-label="云端同步" className="space-y-2.5">
          <h3 className="text-xs font-medium text-secondary">云端同步</h3>
          <PreferencePanel
            baseUrl={apiUrl.trim()}
            accountId={user.id}
            native={native}
            onExpired={expire}
          />
        </section>
      )}
    </div>
  );
}
