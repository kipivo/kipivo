import { useTranslations } from "@kipivo/i18n/desktop";
import { DropdownMenu } from "@kipivo/ui";
import { ChevronUp, FolderOpen, FolderPen, LockKeyhole, ShieldAlert } from "lucide-react";
import type { ChatAccess } from "../../lib/agent.ts";

const icons = {
  readOnly: LockKeyhole,
  workspaceWrite: FolderPen,
  fullAccess: ShieldAlert,
} satisfies Record<ChatAccess, typeof LockKeyhole>;

export type AccessProps = {
  access: ChatAccess;
  builtin?: boolean;
  disabled: boolean;
  hasFolder: boolean;
  menu?: { open: boolean; onOpenChange: (open: boolean) => void };
  onChange: (access: ChatAccess) => void;
  onChooseFolder: () => void;
};

export default function AccessMenu({
  compact = false,
  builtin = false,
  access,
  disabled,
  hasFolder,
  menu,
  onChange,
  onChooseFolder,
}: AccessProps & { compact?: boolean }) {
  const t = useTranslations("app");
  const Icon = icons[access];
  const modes = (["readOnly", "workspaceWrite", "fullAccess"] as const).map((mode) => {
    const ModeIcon = icons[mode];
    return {
      label: t(mode),
      description: t(
        builtin && mode === "fullAccess"
          ? "permissions.builtinFull"
          : builtin && mode === "workspaceWrite"
            ? "permissions.builtinWrite"
            : `permissions.${mode}`,
      ),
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
      {...menu}
      className="shrink-0"
      side="top"
      align="end"
      width="min(20rem, 100vw - 2rem)"
      menuClassName="overflow-x-hidden rounded-xl border-line bg-surface text-ink shadow-lg wrap-anywhere whitespace-normal data-open:opacity-100! data-closed:invisible [&_[data-slot=dropdown-menu-item][data-highlighted]]:bg-hover [&_span[data-unchecked]]:invisible"
      title={t("permissions.label")}
      items={hasFolder ? modes : [...modes, choose]}
      trigger={({ triggerProps }) => (
        <button
          {...triggerProps}
          type="button"
          className={`tool gap-1.25 px-1.5 text-xs/5 aria-expanded:bg-hover disabled:opacity-60 [&>svg]:size-3.5 ${access === "fullAccess" ? "text-accent" : access === "workspaceWrite" ? "text-ink" : ""}`}
          aria-label={t("permissions.current", { mode: t(access) })}
          title={t("permissions.current", { mode: t(access) })}
          disabled={disabled}
        >
          <Icon />
          <span className={compact ? "sr-only" : undefined}>{t(access)}</span>
          {!compact && <ChevronUp />}
        </button>
      )}
    />
  );
}
