import { Button, Dialog, Input, Notice } from "@kipivo/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { consolePaths } from "../console-paths";
import { useMessages } from "../shared";
import { useConsole } from "./context";

export function CreateWorkspace({ compact, close }: { compact: boolean; close?: () => void }) {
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
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        ref={button}
        aria-label={label}
        title={compact ? label : undefined}
        onClick={() => {
          create.reset();
          setOpen(true);
        }}
      >
        <span aria-hidden>+</span>
        <span className={compact ? "sr-only" : undefined}>{label}</span>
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
