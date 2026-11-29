import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { botFields, type RpcInput } from "@kipivo/protocol";
import { Button, Dialog, Input, Textarea, useToast } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useMessages } from "../shared";
import { useWorkbench } from "../workbench";
import { workbenchPaths } from "../workbench-paths";

export function CreateBot({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { navigate },
  } = useWorkbench();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const { locale, t } = useMessages();
  const toast = useToast();
  const cache = useQueryClient();
  const projects = useQuery({ ...client.queries.projects(workspaceId), enabled: open });
  const runners = useQuery({ ...client.queries.runners(workspaceId), enabled: open });
  const executors = [
    ...new Set(runners.data?.flatMap((run) => run.capabilities?.executors ?? [])),
  ].sort();
  const create = useMutation({
    mutationFn: (input: RpcInput["bots"]["create"]) => client.rpc.bots.create(input),
    onSuccess: (bot) => {
      cache.setQueryData(client.queries.bot(workspaceId, bot.id).queryKey, bot);
      cache.setQueryData(client.queries.bots(workspaceId).queryKey, (list) => [
        ...(list ?? []),
        bot,
      ]);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      toast({ title: t("bot.created") });
      setOpen(false);
      void navigate(workbenchPaths.bot(workspaceId, bot.id));
    },
  });
  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="primary"
        onClick={() => {
          create.reset();
          setOpen(true);
        }}
      >
        {t("bot.new")}
      </Button>
      <Dialog
        title={t("bot.new")}
        open={open}
        onOpenChange={(next) => {
          if (!create.isPending) setOpen(next);
        }}
        returnFocus={trigger}
      >
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (create.isPending) return;
            const fields = new FormData(event.currentTarget);
            const read = (key: string) => String(fields.get(key) ?? "").trim();
            const name = read("name");
            const rolePrompt = read("rolePrompt");
            const defaultExecutor = read("defaultExecutor");
            if (!name || !rolePrompt || !defaultExecutor) return;
            create.mutate({
              workspaceId,
              name,
              rolePrompt,
              defaultExecutor,
              defaultProjectId: read("project") || null,
            });
          }}
        >
          <label className="grid gap-1 text-sm font-medium">
            {t("bot.name")}
            <Input name="name" maxLength={botFields.shape.name.maxLength ?? undefined} required />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t("bot.instructions")}
            <Textarea name="rolePrompt" maxLength={32_000} required />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t("command.executor")}
            <Input name="defaultExecutor" list={`${formId}-executors`} maxLength={80} required />
          </label>
          <datalist id={`${formId}-executors`}>
            {executors.map((executor) => (
              <option key={executor} value={executor} />
            ))}
          </datalist>
          <label className="grid gap-1 text-sm font-medium">
            {t("bot.defaultProject")}
            <select
              name="project"
              className="min-h-10 rounded-control border border-line bg-panel px-3 text-sm focus-visible:outline-2 focus-visible:outline-primary"
            >
              <option value="">{t("bot.noDefaultProject")}</option>
              {projects.data?.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          {create.error && (
            <p className="text-sm text-danger" role="alert">
              {actionErrorMessage(create.error, locale)}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)} disabled={create.isPending}>
              {t("approval.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={create.isPending}>
              {t("bot.create")}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
