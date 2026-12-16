import type { ReactNode } from "react";
import { Dialog } from "@kipivo/ui";

export function SettingsDialog({
  title,
  close,
  wide = false,
  children,
}: {
  title: string;
  close: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={title}
      closeLabel="关闭设置"
      width={wide ? "min(94vw, 640px)" : "min(92vw, 540px)"}
      className="max-h-[86dvh] rounded-2xl border-line bg-surface p-5 text-left text-ink shadow-2xl sm:p-5"
    >
      {children}
    </Dialog>
  );
}
