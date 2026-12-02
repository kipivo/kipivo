import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { Badge, Button, ButtonGroup, EmptyState, Notice } from "@kipivo/ui";
import { File01Icon, Icon } from "@kipivo/ui/icons";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Attachment } from "../attachments";
import { useAction } from "../shared";
import { useConsole } from "./context";

type Kind = RpcInput["files"]["list"]["kind"];
type Item = RpcOutput["files"]["list"]["items"][number];
const filters = [
  [undefined, "all", m.fileLibraryAll],
  ["attachment", "attachment", m.fileLibraryAttachment],
  ["artifact_blob", "artifact_blob", m.fileLibraryArtifact],
  ["preview_asset", "preview_asset", m.fileLibraryPreview],
] as const;

export function FileLibrary({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const [kind, setKind] = useState<Kind>();
  const query = useInfiniteQuery({
    queryKey: [...keys.fileLibrary(workspaceId), kind],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      client.rpc.files.list({ workspaceId, kind, cursor: pageParam ?? undefined }, { signal }),
    getNextPageParam: (page) => page.nextCursor,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section className="grid gap-4">
      <h1 className="text-3xl font-semibold tracking-tight">{t(m.fileLibraryTitle)}</h1>
      <ButtonGroup className="w-fit flex-wrap gap-1.5" aria-label={t(m.fileLibraryTitle)}>
        {filters.map(([value, key, label]) => (
          <Button
            key={key}
            size="sm"
            aria-pressed={kind === value}
            variant={kind === value ? "primary" : "ghost"}
            onClick={() => setKind(value)}
          >
            {t(label)}
          </Button>
        ))}
      </ButtonGroup>
      {query.isPending ? (
        <Notice>{t(m.activityLoading)}</Notice>
      ) : query.isError ? (
        <Notice retry={() => void query.refetch()} retryLabel={t(m.commonTryAgain)}>
          {t(m.fileLibraryFailed)}
        </Notice>
      ) : items.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-panel border border-border bg-card">
          {items.map((item) => (
            <LibraryItem key={item.id} workspaceId={workspaceId} file={item} />
          ))}
        </ul>
      ) : (
        <EmptyState title={t(m.fileLibraryEmpty)} />
      )}
      {query.hasNextPage && (
        <Button
          className="w-fit"
          size="sm"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t(m.fileLibraryMore)}
        </Button>
      )}
    </section>
  );
}

function LibraryItem({ workspaceId, file }: { workspaceId: string; file: Item }) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const cache = useQueryClient();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  async function remove() {
    await action.perform(async () => {
      await client.rpc.files.delete({ workspaceId, fileId: file.id });
      await cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
    });
  }
  const label = filters.find(([kind]) => kind === file.kind)?.[2] ?? m.fileLibraryAll;
  return (
    <li className="grid gap-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-control bg-accent text-accent-foreground">
          <Icon icon={File01Icon} size={20} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold wrap-anywhere">{file.filename}</h2>
          <time className="text-xs text-muted-foreground" dateTime={file.createdAt}>
            {new Date(file.createdAt).toLocaleString(locale)}
          </time>
        </div>
        <Badge>{t(label)}</Badge>
      </div>
      <Attachment client={client.files} id={file.id} metadata={file} />
      <p className="text-xs wrap-anywhere text-muted-foreground">
        {t(m.fileLibraryDigest)} <code>{file.sha256}</code>
      </p>
      {action.error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {t(m.fileLibraryDeleteFailed)}
        </p>
      )}
      {confirming ? (
        <div className="grid gap-2">
          <p className="text-sm">{t(m.fileLibraryDeleteConfirm, { name: file.filename })}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={action.pending}
              variant="destructive"
              onClick={() => void remove()}
            >
              {t(m.fileLibraryDelete)}
            </Button>
            <Button size="sm" disabled={action.pending} onClick={() => setConfirming(false)}>
              {t(m.fileLibraryCancel)}
            </Button>
          </div>
        </div>
      ) : (
        <Button className="w-fit" size="sm" onClick={() => setConfirming(true)}>
          {t(m.fileLibraryDelete)}
        </Button>
      )}
    </li>
  );
}
