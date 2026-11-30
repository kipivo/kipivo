import { keys } from "@kipivo/client/react";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { Button, Notice } from "@kipivo/ui";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Attachment } from "../attachments";
import { useAction, useMessages } from "../shared";
import { useConsole } from "./context";

type Kind = RpcInput["files"]["list"]["kind"];
type Item = RpcOutput["files"]["list"]["items"][number];
const filters = [
  [undefined, "files.all"],
  ["attachment", "files.attachments"],
  ["artifact_blob", "files.artifacts"],
  ["preview_asset", "files.previews"],
] as const;

export function FileLibrary({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useMessages();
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
      <h1 className="text-3xl font-semibold tracking-tight">{t("files.title")}</h1>
      <div className="flex flex-wrap gap-2">
        {filters.map(([value, label]) => (
          <Button
            key={label}
            size="sm"
            aria-pressed={kind === value}
            variant={kind === value ? "primary" : "secondary"}
            onClick={() => setKind(value)}
          >
            {t(label)}
          </Button>
        ))}
      </div>
      {query.isPending ? (
        <Notice>{t("activity.loading")}</Notice>
      ) : query.isError ? (
        <Notice retry={() => void query.refetch()} retryLabel={t("common.tryAgain")}>
          {t("files.failed")}
        </Notice>
      ) : items.length ? (
        <ul className="grid gap-3">
          {items.map((item) => (
            <LibraryItem key={item.id} workspaceId={workspaceId} file={item} />
          ))}
        </ul>
      ) : (
        <Notice>{t("files.empty")}</Notice>
      )}
      {query.hasNextPage && (
        <Button
          className="w-fit"
          size="sm"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t("files.more")}
        </Button>
      )}
    </section>
  );
}

function LibraryItem({ workspaceId, file }: { workspaceId: string; file: Item }) {
  const { client } = useConsole();
  const { t, locale } = useMessages();
  const cache = useQueryClient();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  async function remove() {
    await action.perform(async () => {
      await client.rpc.files.delete({ workspaceId, fileId: file.id });
      await cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
    });
  }
  const label = filters.find(([kind]) => kind === file.kind)?.[1] ?? "files.all";
  return (
    <li className="grid gap-2 rounded-panel border border-line bg-panel p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold wrap-anywhere">{file.filename}</h2>
        <time className="text-xs text-muted-foreground" dateTime={file.createdAt}>
          {new Date(file.createdAt).toLocaleString(locale)}
        </time>
      </div>
      <p className="text-xs text-muted-foreground">{t(label)}</p>
      <Attachment client={client.files} id={file.id} metadata={file} />
      <p className="text-xs wrap-anywhere text-muted-foreground">
        {t("files.digest")} <code>{file.sha256}</code>
      </p>
      {action.error !== null && (
        <p role="alert" className="text-sm text-danger">
          {t("files.deleteFailed")}
        </p>
      )}
      {confirming ? (
        <div className="grid gap-2">
          <p className="text-sm">{t("files.deleteConfirm", { name: file.filename })}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={action.pending}
              variant="secondary"
              className="text-danger"
              onClick={() => void remove()}
            >
              {t("files.delete")}
            </Button>
            <Button size="sm" disabled={action.pending} onClick={() => setConfirming(false)}>
              {t("files.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <Button className="w-fit" size="sm" onClick={() => setConfirming(true)}>
          {t("files.delete")}
        </Button>
      )}
    </li>
  );
}
