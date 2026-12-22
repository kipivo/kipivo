import { useTranslations } from "@kipivo/i18n/desktop";
import { DropdownMenu, MotionRoot } from "@kipivo/ui";
import { FolderOpen } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { accessIcons, type AccessProps } from "./access-button.js";

export default function AccessMenu({
  renderButton,
  builtin = false,
  access,
  disabled,
  hasFolder,
  menu,
  onChange,
  onChooseFolder,
}: AccessProps & { renderButton: (props: ComponentProps<"button">) => ReactNode }) {
  const t = useTranslations("app");
  const modes = (["readOnly", "workspaceWrite", "fullAccess"] as const).map((mode) => {
    const ModeIcon = accessIcons[mode];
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
    // Sliding menu rows overflow horizontally and WebKit can pause them when the window blurs.
    <MotionRoot reducedMotion="always">
      <DropdownMenu
        {...menu}
        className="shrink-0"
        side="top"
        align="end"
        width="min(20rem, 100vw - 2rem)"
        menuClassName="overflow-x-hidden rounded-xl border-line bg-surface text-ink shadow-lg wrap-anywhere whitespace-normal data-open:opacity-100! data-closed:invisible [&_[data-slot=dropdown-menu-item][data-highlighted]]:bg-hover [&_span[data-unchecked]]:invisible"
        title={t("permissions.label")}
        items={hasFolder ? modes : [...modes, choose]}
        trigger={({ triggerProps }) => renderButton(triggerProps)}
      />
    </MotionRoot>
  );
}
