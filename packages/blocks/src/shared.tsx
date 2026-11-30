import { translate, type MessageKey } from "@kipivo/i18n/copy";
import type { RunStatus } from "@kipivo/protocol";
import { Badge } from "@kipivo/ui";
import { useLocale } from "@kipivo/i18n";
import { useRef, useState, type ReactNode } from "react";

export function useMessages() {
  const locale = useLocale();
  return {
    locale,
    t: (key: MessageKey, values?: Parameters<typeof translate>[2]) =>
      translate(locale, key, values),
  };
}

export function useAction() {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return {
    pending,
    error,
    clearError: () => setError(null),
    async perform(action: () => void | Promise<void>) {
      if (lock.current) return false;
      lock.current = true;
      setPending(true);
      setError(null);
      try {
        await action();
        return true;
      } catch (failure) {
        setError(failure ?? new Error());
        return false;
      } finally {
        lock.current = false;
        setPending(false);
      }
    },
  };
}

export function Panel({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-panel border border-line bg-panel text-ink">
      <header className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function RunBadge({ status }: { status: RunStatus }) {
  const { t } = useMessages();
  const tone = {
    queued: "neutral",
    dispatching: "info",
    running: "info",
    cancelling: "warning",
    awaiting_review: "warning",
    merging: "info",
    merged: "positive",
    completed: "positive",
    rejected: "neutral",
    failed: "danger",
    cancelled: "neutral",
  } as const;
  return (
    <Badge tone={tone[status]}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(`status.${status}`)}
    </Badge>
  );
}
