import { useTranslations } from "@kipivo/i18n/desktop";
import { DropdownMenu } from "@kipivo/ui";
import { ChevronDown, FolderOpen, FolderPen, LockKeyhole, ShieldAlert } from "lucide-react";
import type { CodexAccess } from "../../lib/agent.ts";

const icons = {
  readOnly: LockKeyhole,
  workspaceWrite: FolderPen,
  fullAccess: ShieldAlert,
} satisfies Record<CodexAccess, typeof LockKeyhole>;

type Props = {
  access: CodexAccess;
  disabled: boolean;
  hasFolder: boolean;
  onChange: (access: CodexAccess) => void;
  onChooseFolder: () => void;
};

export default function CodexAccessMenu({
  access,
  disabled,
  hasFolder,
  onChange,
  onChooseFolder,
}: Props) {
  const t = useTranslations("app");
  const Icon = icons[access];
  const modes = (["readOnly", "workspaceWrite", "fullAccess"] as const).map((mode) => {
    const ModeIcon = icons[mode];
    return {
      label: t(mode),
      description: t(`permissions.${mode}`),
      icon: <ModeIcon />,
      checked: access === mode,
      disabled: disabled || (!hasFolder && mode !== "readOnly"),
      danger: mode === "fullAccess",
      onSelect: () => onChange(mode),
    };
  });
  const choose = {
    label: t("permissions.choose"),
    description: t("permissions.chooseHint"),
    icon: <FolderOpen />,
    divider: true,
    disabled,
    onSelect: onChooseFolder,
  };

  return (
    <DropdownMenu
      className="ml-auto shrink-0"
      side="top"
      align="end"
      width="min(20rem, 100vw - 2rem)"
      // Native dialogs can pause WebView animations before the menu unmounts.
      menuClassName="rounded-xl border-line bg-surface text-ink shadow-lg data-closed:invisible [&_[data-slot=dropdown-menu-item][data-highlighted]]:bg-hover [&_span[data-unchecked]]:invisible"
      title={t("permissions.label")}
      items={hasFolder ? modes : [...modes, choose]}
      trigger={({ triggerProps }) => (
        <button
          {...triggerProps}
          type="button"
          className={`tool gap-1.25 px-1.5 text-xs/5 aria-expanded:bg-hover disabled:opacity-60 [&>svg]:size-3.5 ${access === "fullAccess" ? "text-accent" : access === "workspaceWrite" ? "text-ink" : ""}`}
          aria-label={t("permissions.current", { mode: t(access) })}
          disabled={disabled}
        >
          <Icon />
          {t(access)}
          <ChevronDown />
        </button>
      )}
    />
  );
}
