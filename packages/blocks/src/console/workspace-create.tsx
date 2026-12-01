import { Button, Dialog, Input, Notice } from "@kipivo/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { consolePaths } from "../console-paths";
import { useMessages } from "../shared";
import { useConsole } from "./context";
import { SidebarIcon } from "./sidebar-icon";

export function CreateWorkspace({
  compact,
  iconOnly = false,
  close,
}: {
  compact: boolean;
  iconOnly?: boolean;
  close?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { client, navigation } = useConsole();
  const { t } = useMessages();
  const cache = useQueryClient();
  const create = useMutation({
    mutationFn: (name: string) => client.rpc.workspaces.create({ name }),
    async onSuccess(workspace) {
      await cache.invalidateQueries({ queryKey: client.queries.workspaces().queryKey });
      await navigation.navigate(consolePaths.workspace(workspace.id));
      setOpen(false);
      close?.();
    },
  });
  const label = t("team.create");
  const iconButton = compact || iconOnly;
  return (
    <>
      <Button
        size="sm"
        variant={iconOnly ? "secondary" : "ghost"}
        className={
          iconButton
            ? "size-8 shrink-0 px-0 text-muted-foreground shadow-xs hover:text-foreground"
            : "w-full justify-start gap-2 px-2.5 text-muted-foreground hover:text-foreground"
        }
        ref={button}
        aria-label={label}
        title={label}
        onClick={() => {
          create.reset();
          setOpen(true);
        }}
      >
        <SidebarIcon name="plus" />
        <span className={iconButton ? "sr-only" : undefined}>{label}</span>
      </Button>
      {open && (
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title={label}
          initialFocus={input}
          returnFocus={button}
        >
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const name = input.current?.value.trim();
              if (name) create.mutate(name);
            }}
          >
            <label className="grid gap-1 text-sm">
              {t("team.name")}
              <Input ref={input} name="name" required maxLength={200} />
            </label>
            {create.isError && <Notice>{t("team.actionFailed")}</Notice>}
            <Button variant="primary" type="submit" disabled={create.isPending}>
              {label}
            </Button>
          </form>
        </Dialog>
      )}
    </>
  );
}
