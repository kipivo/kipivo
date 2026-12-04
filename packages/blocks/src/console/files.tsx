import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import {
  AlertDialog,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  Notice,
  useToast,
} from "@kipivo/ui";
import {
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  Download01Icon,
  File01Icon,
  Icon,
  Layout01Icon,
  Menu01Icon,
  MoreHorizontalCircle01Icon,
  Search01Icon,
} from "@kipivo/ui/icons";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { saveDownloadedFile } from "@kipivo/diff/attachments";
import { useHost } from "../host";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "./context";
import { Title } from "./presentation";

type Kind = RpcInput["files"]["list"]["kind"];
type Item = RpcOutput["files"]["list"]["items"][number];
const filters = [
  [undefined, "all", m.fileLibraryAll],
  ["attachment", "attachment", m.fileLibraryAttachment],
  ["artifact_blob", "artifact_blob", m.fileLibraryArtifact],
  ["preview_asset", "preview_asset", m.fileLibraryPreview],
] as const;

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.ceil(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function fileTone(mimeType: string) {
  if (mimeType.startsWith("image/")) return "bg-info/10 text-info";
  if (mimeType === "application/pdf") return "bg-destructive/10 text-destructive";
  if (mimeType.includes("json") || mimeType.includes("javascript") || mimeType.includes("xml")) {
    return "bg-warning/15 text-warning";
  }
  return "bg-accent text-accent-foreground";
}

export function FileLibrary({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const [kind, setKind] = useState<Kind>();
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"list" | "grid">("list");

  const query = useInfiniteQuery({
    queryKey: [...keys.fileLibrary(workspaceId), kind],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      client.rpc.files.list({ workspaceId, kind, cursor: pageParam ?? undefined }, { signal }),
    getNextPageParam: (page) => page.nextCursor,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const term = search.trim().toLocaleLowerCase();
  const visible = term
    ? items.filter(
        (file) =>
          file.filename.toLocaleLowerCase().includes(term) ||
          file.mimeType.toLocaleLowerCase().includes(term),
      )
    : items;

  return (
    <section className="mx-auto grid w-full max-w-4xl min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Title>{t(m.fileLibraryTitle)}</Title>
        <div className="flex h-9 w-full min-w-44 items-center gap-2 rounded-full border border-border bg-card px-3 focus-within:border-ring sm:w-60">
          <Icon
            icon={Search01Icon}
            size={15}
            aria-hidden
            className="shrink-0 text-muted-foreground"
          />
          <input
            type="search"
            aria-label={t(m.fileLibrarySearchPlaceholder)}
            placeholder={t(m.fileLibrarySearchPlaceholder)}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
          />
          {search && (
            <button
              type="button"
              aria-label={t(m.approvalCancel)}
              onClick={() => setSearch("")}
              className="flex size-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Icon icon={Cancel01Icon} size={13} aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label={t(m.fileLibraryTitle)} className="flex flex-wrap gap-1">
          {filters.map(([value, key, label]) => {
            const active = kind === value;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setKind(value)}
                className={`h-8 cursor-pointer rounded-full px-3 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                  active
                    ? "bg-foreground/10 font-semibold text-foreground"
                    : "font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                }`}
              >
                {t(label)}
              </button>
            );
          })}
        </div>

        <div className="inline-flex items-center rounded-full border border-border bg-card p-0.5">
          <button
            type="button"
            aria-label={t(m.fileLibraryViewGrid)}
            title={t(m.fileLibraryViewGrid)}
            aria-pressed={view === "grid"}
            onClick={() => setView("grid")}
            className={`flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors ${
              view === "grid"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Icon icon={Layout01Icon} size={14} aria-hidden />
          </button>
          <button
            type="button"
            aria-label={t(m.fileLibraryViewList)}
            title={t(m.fileLibraryViewList)}
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
            className={`flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors ${
              view === "list"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Icon icon={Menu01Icon} size={14} aria-hidden />
          </button>
        </div>
      </div>

      {query.isPending ? (
        <Notice>{t(m.activityLoading)}</Notice>
      ) : query.isError ? (
        <Notice retry={() => void query.refetch()} retryLabel={t(m.commonTryAgain)}>
          {t(m.fileLibraryFailed)}
        </Notice>
      ) : items.length ? (
        visible.length ? (
          view === "list" ? (
            <ul className="divide-y divide-border/60 border-t border-border/60">
              {visible.map((item) => (
                <LibraryRow key={item.id} workspaceId={workspaceId} file={item} />
              ))}
            </ul>
          ) : (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
              {visible.map((item) => (
                <LibraryCard key={item.id} workspaceId={workspaceId} file={item} />
              ))}
            </ul>
          )
        ) : (
          <EmptyState
            title={t(query.hasNextPage ? m.fileLibrarySearchMoreHint : m.fileLibrarySearchEmpty)}
          />
        )
      ) : (
        <EmptyState title={t(m.fileLibraryEmpty)} />
      )}

      {query.hasNextPage && (
        <div className="flex justify-center pt-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t(m.fileLibraryMore)}
          </Button>
        </div>
      )}
    </section>
  );
}

function useLibraryFileActions(workspaceId: string, file: Item) {
  const { client } = useConsole();
  const { copyText } = useHost();
  const { t } = useLocale();
  const toast = useToast();
  const cache = useQueryClient();
  const removeAction = useAction();
  const [downloading, setDownloading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function download() {
    if (downloading) return;
    setDownloading(true);
    try {
      const response = await client.files.download(file.id);
      saveDownloadedFile(await response.blob(), file.filename);
    } catch {
      toast({ kind: "error", title: t(m.attachmentUnavailable) });
    } finally {
      setDownloading(false);
    }
  }

  async function copyDigest() {
    try {
      if (copyText) await copyText(file.sha256);
      else await navigator.clipboard.writeText(file.sha256);
      toast({ title: t(m.copySucceeded) });
    } catch {
      toast({ kind: "error", title: t(m.copyFailed) });
    }
  }

  async function remove() {
    await removeAction.perform(async () => {
      await client.rpc.files.delete({ workspaceId, fileId: file.id });
      await cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      setConfirmOpen(false);
    });
  }

  return {
    downloading,
    removing: removeAction.pending,
    removeError: removeAction.error !== null,
    confirmOpen,
    setConfirmOpen,
    download,
    copyDigest,
    remove,
  };
}

function FileActions({
  file,
  actions,
}: {
  file: Item;
  actions: ReturnType<typeof useLibraryFileActions>;
}) {
  const { t } = useLocale();
  return (
    <>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          size="sm"
          variant="ghost"
          className="size-8 px-0 text-muted-foreground hover:text-foreground"
          aria-label={t(m.attachmentDownload, { name: file.filename })}
          title={t(m.attachmentDownload, { name: file.filename })}
          disabled={actions.downloading}
          onClick={() => void actions.download()}
        >
          <Icon icon={Download01Icon} size={15} aria-hidden />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                size="sm"
                variant="ghost"
                className="size-8 px-0 text-muted-foreground hover:text-foreground"
                aria-label={file.filename}
              >
                <Icon icon={MoreHorizontalCircle01Icon} size={16} aria-hidden />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => void actions.download()}>
              <Icon icon={Download01Icon} size={15} aria-hidden />
              {t(m.attachmentDownload, { name: file.filename })}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void actions.copyDigest()}>
              <Icon icon={Copy01Icon} size={15} aria-hidden />
              {t(m.fileLibraryCopyDigest)}
            </DropdownMenuItem>
            <DropdownMenuSeparator className="my-1" />
            <DropdownMenuItem
              className="text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive"
              onClick={() => actions.setConfirmOpen(true)}
            >
              <Icon icon={Delete02Icon} size={15} aria-hidden />
              {t(m.fileLibraryDelete)}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog
        title={t(m.fileLibraryDelete)}
        description={t(m.fileLibraryDeleteConfirm, { name: file.filename })}
        open={actions.confirmOpen}
        onOpenChange={(open) => {
          if (!actions.removing) actions.setConfirmOpen(open);
        }}
      >
        {actions.removeError && (
          <p role="alert" className="text-sm text-destructive">
            {t(m.fileLibraryDeleteFailed)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={actions.removing}
            onClick={() => actions.setConfirmOpen(false)}
          >
            {t(m.fileLibraryCancel)}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={actions.removing}
            onClick={() => void actions.remove()}
          >
            {t(m.fileLibraryDelete)}
          </Button>
        </div>
      </AlertDialog>
    </>
  );
}

function LibraryRow({ workspaceId, file }: { workspaceId: string; file: Item }) {
  const { locale, t } = useLocale();
  const actions = useLibraryFileActions(workspaceId, file);
  const label = filters.find(([kind]) => kind === file.kind)?.[2] ?? m.fileLibraryAll;

  return (
    <li className="group flex min-w-0 items-center gap-3 rounded-control px-2 py-2.5 transition-colors hover:bg-accent/55">
      <span
        className={`grid size-8 shrink-0 place-items-center rounded-lg ${fileTone(file.mimeType)}`}
      >
        <Icon icon={File01Icon} size={16} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">{file.filename}</p>
        <p className="truncate text-xs tabular-nums text-muted-foreground">
          <time dateTime={file.createdAt}>{new Date(file.createdAt).toLocaleString(locale)}</time>
          {" · "}
          {formatFileSize(file.sizeBytes)}
          {" · "}
          {file.mimeType}
        </p>
        <p
          className="truncate font-mono text-[11px] text-muted-foreground/85 select-all"
          title={file.sha256}
        >
          SHA-256 {file.sha256}
        </p>
      </div>
      <Badge className="hidden shrink-0 sm:inline-flex">{t(label)}</Badge>
      <FileActions file={file} actions={actions} />
    </li>
  );
}

function LibraryCard({ workspaceId, file }: { workspaceId: string; file: Item }) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const actions = useLibraryFileActions(workspaceId, file);
  const label = filters.find(([kind]) => kind === file.kind)?.[2] ?? m.fileLibraryAll;
  const [previewUrl, setPreviewUrl] = useState<string>();

  useEffect(() => {
    if (!file.mimeType.startsWith("image/")) return;
    const abort = new AbortController();
    let url: string | undefined;
    void client.files
      .download(file.id, abort.signal)
      .then(async (response) => {
        const blob = await response.blob();
        if (!abort.signal.aborted && blob.type === file.mimeType) {
          url = URL.createObjectURL(blob);
          setPreviewUrl(url);
        }
      })
      .catch(() => {});
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client.files, file.id, file.mimeType]);

  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-card shadow-card transition-colors hover:border-ring/60">
      <div className="flex h-28 items-center justify-center overflow-hidden border-b border-border/70 bg-muted/40">
        {previewUrl ? (
          <img src={previewUrl} alt={file.filename} className="size-full object-cover" />
        ) : (
          <span className={`grid size-11 place-items-center rounded-xl ${fileTone(file.mimeType)}`}>
            <Icon icon={File01Icon} size={22} aria-hidden />
          </span>
        )}
      </div>
      <div className="flex min-w-0 items-start gap-2 p-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground" title={file.filename}>
            {file.filename}
          </p>
          <p className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground">
            {formatFileSize(file.sizeBytes)} ·{" "}
            <time dateTime={file.createdAt}>
              {new Date(file.createdAt).toLocaleDateString(locale)}
            </time>
          </p>
          <p
            className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/85 select-all"
            title={file.sha256}
          >
            SHA-256 {file.sha256}
          </p>
          <Badge className="mt-2">{t(label)}</Badge>
        </div>
        <FileActions file={file} actions={actions} />
      </div>
    </li>
  );
}
