import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Dialog } from "@kipivo/ui";
import { useId, useRef, useState, type ReactNode } from "react";
import { useAction } from "@kipivo/diff/shared";

export type Bot = RpcOutput["bots"]["get"];

export const selectClass =
  "min-h-10 w-full rounded-control border border-border bg-card px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-primary sm:text-sm";

export function SettingsSection({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="grid min-w-0 gap-4" aria-labelledby={id}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h2 id={id} className="text-base font-semibold tracking-tight">
            {title}
          </h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

export function SettingsField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (props: { id: string; "aria-describedby"?: string }) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="grid min-w-0 gap-1.5">
      <label className="text-sm font-medium" htmlFor={id}>
        {label}
      </label>
      {children({ id, "aria-describedby": hintId })}
      {hint && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

export function SettingsError({ error }: { error: unknown }) {
  const { locale } = useLocale();
  if (error == null) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {actionErrorMessage(error, locale)}
    </p>
  );
}

export function SettingsListStatus({
  pending,
  error,
  retry,
}: {
  pending: boolean;
  error: unknown;
  retry: () => void;
}) {
  const { t } = useLocale();
  if (pending)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t(m.mobileLoading)}
      </p>
    );
  if (error == null) return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <SettingsError error={error} />
      <Button size="sm" onClick={retry}>
        {t(m.botSettingsRefresh)}
      </Button>
    </div>
  );
}

export function RemoveSetting({
  label,
  description,
  item,
  remove,
  onRemoved,
}: {
  label: string;
  description?: string;
  item?: string;
  remove: () => Promise<unknown>;
  onRemoved: () => void;
}) {
  const { t } = useLocale();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        className="text-destructive"
        onClick={() => {
          action.clearError();
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(visible) => {
          if (!action.pending) setOpen(visible);
        }}
        title={label}
        description={description}
        returnFocus={trigger}
      >
        {item && <p className="mb-4 line-clamp-3 text-sm wrap-anywhere">{item}</p>}
        <SettingsError error={action.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => setOpen(false)} disabled={action.pending}>
            {t(m.botSettingsCancel)}
          </Button>
          <Button
            className="border-destructive text-destructive"
            disabled={action.pending}
            onClick={() =>
              void action.perform(async () => {
                await remove();
                setOpen(false);
                onRemoved();
              })
            }
          >
            {label}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

export function SettingsTime({ value, timeZone }: { value: string; timeZone?: string }) {
  const { locale } = useLocale();
  const date = new Date(value);
  return (
    <time className="tabular-nums" dateTime={value}>
      {date.toLocaleString(locale || undefined, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone,
      })}
    </time>
  );
}
