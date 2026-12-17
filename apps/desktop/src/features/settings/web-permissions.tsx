import { useState, type Dispatch, type SetStateAction } from "react";
import { SettingsCard, SettingsSection, Switch } from "@kipivo/ui";
import { formatAppError } from "../../lib/app-error";
import { Bots, type BotView } from "../../mygo.gen";

const permissions = [
  {
    name: "搜索网页",
    capability: "web_search",
    chat: "webSearch",
    scheduled: "scheduledWebSearch",
  },
  {
    name: "读取公开网页",
    capability: "fetch_content",
    chat: "fetchContent",
    scheduled: "scheduledFetchContent",
  },
] as const;

export function WebPermissions({
  bot,
  setBots,
}: {
  bot: BotView;
  setBots: Dispatch<SetStateAction<BotView[]>>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function change(permission: (typeof permissions)[number], scope: "chat" | "scheduled") {
    if (saving) return;
    setSaving(true);
    setError("");
    const field = permission[scope];
    const input = { botId: bot.id, capability: permission.capability, enabled: !bot[field] };
    try {
      const saved =
        scope === "chat"
          ? await Bots.setBotWebPermission(input)
          : await Bots.setBotScheduledWebPermission(input);
      setBots((bots) =>
        bots.map((item) => (item.id === saved.id ? { ...item, [field]: saved[field] } : item)),
      );
    } catch (err) {
      setError(formatAppError(err, "保存联网权限失败，请重试。"));
    } finally {
      setSaving(false);
    }
  }
  const row = "grid grid-cols-[minmax(0,1fr)_4rem_5rem] items-center gap-2 px-4 py-2.5";
  return (
    <SettingsSection title={`${bot.name} 的自动联网权限`}>
      <SettingsCard>
        <div className={row + " text-center text-secondary"}>
          <span className="text-left">允许自动执行</span>
          <span>聊天</span>
          <span>定时任务</span>
        </div>
        {permissions.map((permission) => (
          <div className={row} key={permission.capability}>
            <span>{permission.name}</span>
            {(["chat", "scheduled"] as const).map((scope) => (
              <div key={scope} className="flex justify-center">
                <Switch
                  size="sm"
                  className="[--color-input:var(--color-secondary)]"
                  aria-label={(scope === "chat" ? "聊天自动" : "定时任务允许") + permission.name}
                  checked={!!bot[permission[scope]]}
                  disabled={saving}
                  onChange={() => void change(permission, scope)}
                />
              </div>
            ))}
          </div>
        ))}
      </SettingsCard>
      {error && (
        <p role="alert" className="text-accent">
          {error}
        </p>
      )}
      <p className="text-[11px] leading-relaxed text-secondary">
        关闭后，聊天会先询问你，定时任务不能自行使用该权限。查询天气、汇率只需允许搜索网页。
      </p>
    </SettingsSection>
  );
}
