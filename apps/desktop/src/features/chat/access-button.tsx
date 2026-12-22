import { useTranslations } from "@kipivo/i18n/desktop";
import { ChevronUp, FolderPen, LockKeyhole, Plug, ShieldAlert } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
import type { ChatAccess, ModelSelection } from "../../lib/agent.js";
import { useDeferredPopup } from "./use-deferred-popup.js";

const loadMenu = () => import("./access-menu.js");

export const accessIcons = {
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

export function Permissions({
  selection: { model },
  permissions,
  compact = false,
}: {
  selection: ModelSelection;
  permissions: AccessProps;
  compact?: boolean;
}) {
  const t = useTranslations("app");
  if (model.kind !== "acp") return <AccessButton {...permissions} compact={compact} />;
  const label = t("external");
  return (
    <span className="flex min-h-8 items-center gap-1.5 px-1.5 text-xs text-secondary" title={label}>
      <Plug size={15} />
      <span className={compact ? "sr-only" : undefined}>{label}</span>
    </span>
  );
}

function AccessButton({ compact, ...props }: AccessProps & { compact: boolean }) {
  const t = useTranslations("app");
  const { access, disabled, menu } = props;
  const Icon = accessIcons[access];
  const label = t("permissions.current", { mode: t(access) });
  const [localOpen, setLocalOpen] = useState(false);
  const { open, onOpenChange } = menu ?? { open: localOpen, onOpenChange: setLocalOpen };
  const { trigger, Popup: Menu } = useDeferredPopup(loadMenu, open, onOpenChange);
  const initialFocus = useRef<0 | -1 | null>(null);

  function renderButton(triggerProps: ComponentProps<"button">) {
    return (
      <button
        {...triggerProps}
        type="button"
        className={`tool shrink-0 gap-1.25 px-1.5 text-xs/5 aria-expanded:bg-hover aria-busy:cursor-progress disabled:opacity-60 [&>svg]:size-3.5 ${access === "fullAccess" ? "text-accent" : access === "workspaceWrite" ? "text-ink" : ""}`}
        aria-label={label}
        title={label}
        disabled={disabled}
      >
        <Icon />
        <span className={compact ? "sr-only" : undefined}>{t(access)}</span>
        {!compact && <ChevronUp />}
      </button>
    );
  }

  if (Menu) {
    // The first key went to the lightweight button. Subsequent opens are
    // handled by the dropdown's own trigger and keyboard navigation.
    return (
      <span
        className="contents"
        onFocus={({ target }) => {
          const index = initialFocus.current;
          if (index === null || target.getAttribute("role") !== "menu") return;
          initialFocus.current = null;
          Array.from(target.querySelectorAll<HTMLElement>('[role^="menuitem"]')).at(index)?.focus();
        }}
      >
        <Menu {...props} menu={{ open, onOpenChange }} renderButton={renderButton} />
      </span>
    );
  }
  return renderButton({
    ref: trigger,
    "aria-haspopup": "menu",
    "aria-expanded": false,
    "aria-busy": open,
    onClick: (event) => {
      initialFocus.current = event.detail === 0 ? 0 : null;
      onOpenChange(!open);
    },
    onKeyDown: (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        initialFocus.current = event.key === "ArrowUp" ? -1 : 0;
        onOpenChange(true);
      }
    },
  });
}
