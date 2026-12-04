import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { botFields, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import {
  AlertDialog,
  Button,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Select,
  Textarea,
  useToast,
} from "@kipivo/ui";
import {
  Clock01Icon,
  Copy01Icon,
  Delete02Icon,
  Download01Icon,
  Icon,
  MoreHorizontalCircle01Icon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
} from "@kipivo/ui/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { saveDownloadedFile } from "@kipivo/diff/attachments";
import { useConsole } from "@kipivo/blocks";
import { consolePaths } from "@kipivo/blocks/console-paths";
import { duplicateBotName, nextBotAfterDelete, tomorrowMorningIso } from "./workbench-data";

type Bot = RpcOutput["bots"]["list"][number];

function templateFilename(name: string) {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return `${slug || "kipivo-bot"}.json`;
}

export function BotActionsMenu({
  bot,
  workspaceId,
  currentBotId,
  snoozed,
  triggerClassName,
  iconSize = 17,
  onNavigate,
}: {
  bot: Bot;
  workspaceId: string;
  currentBotId?: string;
  snoozed: boolean;
  triggerClassName?: string;
  iconSize?: number;
  onNavigate?: () => void;
}) {
  const {
    client,
    navigation: { navigate },
  } = useConsole();
  const { locale, t } = useLocale();
  const toast = useToast();
  const cache = useQueryClient();
  const trigger = useRef<HTMLButtonElement>(null);
  const editFormId = useId();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [name, setName] = useState(bot.name);
  const [rolePrompt, setRolePrompt] = useState(bot.rolePrompt);
  const [projectId, setProjectId] = useState(bot.defaultProjectId ?? "");
  const projects = useQuery({
    ...client.queries.projects(workspaceId),
    enabled: editOpen,
  });

  const organize = useMutation({
    mutationFn: (input: RpcInput["bots"]["organize"]) => client.rpc.bots.organize(input),
    onSuccess: (item) => {
      cache.setQueryData(client.queries.bot(workspaceId, item.id).queryKey, item);
      void cache.invalidateQueries({ queryKey: client.queries.bots(workspaceId).queryKey });
    },
    onError: (error) =>
      toast({
        kind: "error",
        title: t(m.botOrganizeFailed),
        description: actionErrorMessage(error, locale),
      }),
  });

  const update = useMutation({
    mutationFn: (input: RpcInput["bots"]["update"]) => client.rpc.bots.update(input),
    onSuccess: (updated) => {
      cache.setQueryData(client.queries.bot(workspaceId, updated.id).queryKey, updated);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      toast({ title: t(m.botUpdated) });
      setEditOpen(false);
    },
    onError: (error) =>
      toast({
        kind: "error",
        title: t(m.botUpdateFailed),
        description: actionErrorMessage(error, locale),
      }),
  });

  const duplicate = useMutation({
    mutationFn: () =>
      client.rpc.bots.create({
        workspaceId,
        name: duplicateBotName(bot.name, t(m.botCopySuffix)),
        rolePrompt: bot.rolePrompt,
        defaultProjectId: bot.defaultProjectId,
        defaultExecutor: bot.defaultExecutor,
        defaultModel: bot.defaultModel,
        approvalMode: bot.approvalMode,
        runtimeMode: bot.runtimeMode,
        preferredRunnerId: bot.preferredRunnerId,
        ...(bot.requiredLabels?.length ? { requiredLabels: bot.requiredLabels } : {}),
      }),
    onSuccess: (created) => {
      cache.setQueryData(client.queries.bot(workspaceId, created.id).queryKey, created);
      cache.setQueryData(client.queries.bots(workspaceId).queryKey, (list) => [
        ...(list ?? []),
        created,
      ]);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      toast({ title: t(m.botDuplicated) });
      onNavigate?.();
      void navigate(consolePaths.bot(workspaceId, created.id));
    },
    onError: (error) =>
      toast({
        kind: "error",
        title: t(m.botDuplicateFailed),
        description: actionErrorMessage(error, locale),
      }),
  });

  const exportTemplate = useMutation({
    mutationFn: async () => {
      const template = await client.rpc.bots.template({ botId: bot.id });
      saveDownloadedFile(
        new Blob([JSON.stringify(template, null, 2)], { type: "application/json" }),
        templateFilename(bot.name),
      );
    },
    onError: (error) =>
      toast({
        kind: "error",
        title: t(m.settingsFailed),
        description: actionErrorMessage(error, locale),
      }),
  });

  const remove = useMutation({
    mutationFn: () => client.rpc.bots.delete({ botId: bot.id }),
    onSuccess: () => {
      const list = cache.getQueryData(client.queries.bots(workspaceId).queryKey) ?? [];
      const nextId = bot.id === currentBotId ? nextBotAfterDelete(list, bot.id) : undefined;
      cache.setQueryData(client.queries.bots(workspaceId).queryKey, (items) =>
        items?.filter(({ id }) => id !== bot.id),
      );
      cache.removeQueries({ queryKey: client.queries.bot(workspaceId, bot.id).queryKey });
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      toast({ title: t(m.botDeleted) });
      setDeleteOpen(false);
      if (bot.id === currentBotId) {
        onNavigate?.();
        void navigate(
          nextId ? consolePaths.bot(workspaceId, nextId) : consolePaths.bots(workspaceId),
          { replace: true },
        );
      }
    },
    onError: (error) =>
      toast({
        kind: "error",
        title: t(m.botDeleteFailed),
        description: actionErrorMessage(error, locale),
      }),
  });

  const busy =
    organize.isPending ||
    update.isPending ||
    duplicate.isPending ||
    exportTemplate.isPending ||
    remove.isPending;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={trigger}
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={t(m.botThreadActions, { name: bot.name })}
              title={t(m.botThreadActions, { name: bot.name })}
              className={triggerClassName}
            >
              <Icon icon={MoreHorizontalCircle01Icon} size={iconSize} aria-hidden />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={() => {
              update.reset();
              setName(bot.name);
              setRolePrompt(bot.rolePrompt);
              setProjectId(bot.defaultProjectId ?? "");
              setEditOpen(true);
            }}
          >
            <Icon icon={PencilEdit02Icon} size={15} aria-hidden />
            {t(m.botEdit)}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => organize.mutate({ botId: bot.id, pinned: !bot.pinnedAt })}
          >
            <Icon icon={bot.pinnedAt ? PinOffIcon : PinIcon} size={15} aria-hidden />
            {t(bot.pinnedAt ? m.botUnpin : m.botPin)}
          </DropdownMenuItem>
          {snoozed ? (
            <DropdownMenuItem
              onClick={() => organize.mutate({ botId: bot.id, snoozedUntil: null })}
            >
              <Icon icon={Clock01Icon} size={15} aria-hidden />
              {t(m.botUnsnooze)}
            </DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuItem
                onClick={() =>
                  organize.mutate({
                    botId: bot.id,
                    snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
                  })
                }
              >
                <Icon icon={Clock01Icon} size={15} aria-hidden />
                {t(m.botSnooze)}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  organize.mutate({
                    botId: bot.id,
                    snoozedUntil: tomorrowMorningIso(Date.now()),
                  })
                }
              >
                <Icon icon={Clock01Icon} size={15} aria-hidden />
                {t(m.botSnoozeTomorrow)}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator className="my-1" />
          <DropdownMenuItem onClick={() => duplicate.mutate()}>
            <Icon icon={Copy01Icon} size={15} aria-hidden />
            {t(m.botDuplicate)}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => exportTemplate.mutate()}>
            <Icon icon={Download01Icon} size={15} aria-hidden />
            {t(m.templateExport)}
          </DropdownMenuItem>
          <DropdownMenuSeparator className="my-1" />
          <DropdownMenuItem
            className="text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive"
            onClick={() => {
              remove.reset();
              setDeleteOpen(true);
            }}
          >
            <Icon icon={Delete02Icon} size={15} aria-hidden />
            {t(m.botDelete)}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        title={t(m.botEdit)}
        open={editOpen}
        onOpenChange={(next) => {
          if (!update.isPending) setEditOpen(next);
        }}
        returnFocus={trigger}
      >
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (update.isPending) return;
            const trimmedName = name.trim();
            const trimmedPrompt = rolePrompt.trim();
            if (!trimmedName || !trimmedPrompt) return;
            update.mutate({
              botId: bot.id,
              name: trimmedName,
              rolePrompt: trimmedPrompt,
              defaultProjectId: projectId || null,
            });
          }}
        >
          <div className="grid gap-1.5">
            <label htmlFor={`${editFormId}-name`} className="text-sm font-medium">
              {t(m.botName)}
            </label>
            <Input
              id={`${editFormId}-name`}
              name="name"
              required
              maxLength={botFields.shape.name.maxLength ?? 200}
              disabled={update.isPending}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor={`${editFormId}-prompt`} className="text-sm font-medium">
              {t(m.botInstructions)}
            </label>
            <Textarea
              id={`${editFormId}-prompt`}
              name="rolePrompt"
              required
              rows={4}
              maxLength={botFields.shape.rolePrompt.maxLength ?? 32_000}
              disabled={update.isPending}
              value={rolePrompt}
              onChange={(event) => setRolePrompt(event.target.value)}
            />
          </div>
          <Select
            label={t(m.botDefaultProject)}
            value={projectId}
            disabled={update.isPending}
            items={[
              { value: "", label: t(m.botNoDefaultProject) },
              ...(projects.data ?? []).map((item) => ({ value: item.id, label: item.name })),
            ]}
            onValueChange={setProjectId}
          />
          <div className="flex justify-end gap-2 pt-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={update.isPending}
              onClick={() => setEditOpen(false)}
            >
              {t(m.botSettingsCancel)}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={update.isPending || !name.trim() || !rolePrompt.trim()}
            >
              {t(m.settingsSave)}
            </Button>
          </div>
        </form>
      </Dialog>

      <AlertDialog
        title={t(m.botDelete)}
        description={t(m.botDeleteConfirm, { name: bot.name })}
        open={deleteOpen}
        onOpenChange={(next) => {
          if (!remove.isPending) setDeleteOpen(next);
        }}
        returnFocus={trigger}
      >
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => setDeleteOpen(false)}
          >
            {t(m.botSettingsCancel)}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {t(m.botDelete)}
          </Button>
        </div>
      </AlertDialog>
    </>
  );
}
