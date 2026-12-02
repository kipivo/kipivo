import { Attachment01Icon, Cancel01Icon, Icon } from "@kipivo/ui/icons";
import type { KipivoClient } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { attachmentDownload, attachmentFileInfo, attachmentRemove } from "@kipivo/i18n/messages";
import {
  attachmentMime,
  maxAttachmentCount,
  maxFileBytes,
  maxRunAttachmentBytes,
  type FileMetadata,
} from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { buttonVariants } from "@kipivo/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentProps,
  type DragEvent,
} from "react";
import { useMessages } from "./shared";

type FileClient = KipivoClient["files"];

export function useFileSelection(target?: { files: FileClient; workspaceId: string }) {
  const { t, locale } = useMessages();
  const [files, setFiles] = useState<FileMetadata[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const active = useRef(false);

  async function add(selection: readonly File[]) {
    if (!target || active.current || !selection.length) return;
    const candidates = selection.map((file) => ({
      file,
      mime: attachmentMime.safeParse(file.type),
    }));
    const total =
      files.reduce((size, file) => size + file.sizeBytes, 0) +
      selection.reduce((size, file) => size + file.size, 0);
    if (
      files.length + selection.length > maxAttachmentCount ||
      total > maxRunAttachmentBytes ||
      candidates.some(
        ({ file, mime }) => !mime.success || file.size < 1 || file.size > maxFileBytes,
      )
    ) {
      setError(t("attachment.invalid"));
      return;
    }
    active.current = true;
    setBusy(true);
    setError(undefined);
    try {
      for (const { file, mime } of candidates) {
        if (!mime.success) continue;
        const uploaded = await target.files.upload(target.workspaceId, file.name, mime.data, file);
        setFiles((list) => [...list, uploaded]);
      }
    } catch (failure) {
      setError(actionErrorMessage(failure, locale));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return {
    files,
    busy,
    error,
    add,
    clear: () => setFiles([]),
    remove: (id: string) => setFiles((list) => list.filter((file) => file.id !== id)),
    events: target
      ? {
          onDragOver(event: DragEvent) {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          },
          onDrop(event: DragEvent) {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            void add(Array.from(event.dataTransfer.files));
          },
          onPaste(event: ClipboardEvent) {
            const images = Array.from(event.clipboardData.files).filter((file) =>
              file.type.startsWith("image/"),
            );
            if (!images.length) return;
            event.preventDefault();
            void add(images);
          },
        }
      : undefined,
  };
}

export function FileInput({
  label,
  ...props
}: Omit<ComponentProps<"input">, "type" | "id" | "className"> & { label: string }) {
  const id = useId();
  return (
    <div>
      <input {...props} id={id} type="file" className="peer sr-only" />
      <label
        htmlFor={id}
        className={`${buttonVariants({ size: "sm", variant: "secondary" })} cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-disabled:cursor-not-allowed peer-disabled:opacity-50`}
      >
        {label}
      </label>
    </div>
  );
}

export function FileAttachButton({
  selection,
  disabled,
}: {
  selection: ReturnType<typeof useFileSelection>;
  disabled?: boolean;
}) {
  const { t } = useMessages();
  const id = useId();
  const label = t("attachment.choose");
  return (
    <div className="inline-flex">
      <input
        id={id}
        type="file"
        className="peer sr-only"
        accept={attachmentMime.options.join(",")}
        multiple
        disabled={disabled || selection.busy}
        onChange={(event) => {
          void selection.add(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <label
        htmlFor={id}
        title={label}
        className={`${buttonVariants({ size: "sm", variant: "ghost" })} size-8 cursor-pointer px-0 text-muted-foreground hover:text-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-disabled:cursor-not-allowed peer-disabled:opacity-50`}
      >
        <Icon icon={Attachment01Icon} size={16} aria-hidden />
        <span className="sr-only">{label}</span>
      </label>
    </div>
  );
}

export function FileSelectionList({
  selection,
  disabled,
}: {
  selection: ReturnType<typeof useFileSelection>;
  disabled?: boolean;
}) {
  const { t, locale } = useMessages();
  if (!selection.busy && !selection.error && !selection.files.length) return null;
  return (
    <div className="grid gap-1.5 text-sm">
      {selection.busy && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("attachment.uploading")}
        </p>
      )}
      {selection.error && (
        <p role="alert" className="text-xs text-destructive">
          {selection.error}
        </p>
      )}
      {selection.files.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {selection.files.map((file) => (
            <li key={file.id} className="min-w-0 max-w-full">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-auto! min-h-7 max-w-full rounded-full py-0.5 text-xs"
                aria-label={attachmentRemove({ name: file.filename }, { locale })}
                disabled={disabled || selection.busy}
                onClick={() => selection.remove(file.id)}
              >
                <span className="min-w-0 text-start wrap-anywhere">{file.filename}</span>
                <Icon icon={Cancel01Icon} aria-hidden className="size-3 shrink-0" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function FilePicker({
  selection,
  disabled,
}: {
  selection: ReturnType<typeof useFileSelection>;
  disabled?: boolean;
}) {
  const { t, locale } = useMessages();
  return (
    <div className="grid gap-2 text-sm">
      <FileInput
        label={t("attachment.choose")}
        accept={attachmentMime.options.join(",")}
        multiple
        disabled={disabled || selection.busy}
        onChange={(event) => {
          void selection.add(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      {selection.busy && <p role="status">{t("attachment.uploading")}</p>}
      {selection.error && (
        <p role="alert" className="text-destructive">
          {selection.error}
        </p>
      )}
      {selection.files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {selection.files.map((file) => (
            <li key={file.id} className="min-w-0 max-w-full">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-auto! min-h-control-sm max-w-full rounded-full py-1"
                aria-label={attachmentRemove({ name: file.filename }, { locale })}
                disabled={disabled || selection.busy}
                onClick={() => selection.remove(file.id)}
              >
                <span className="min-w-0 text-start wrap-anywhere">{file.filename}</span>
                <Icon icon={Cancel01Icon} aria-hidden className="size-3 shrink-0" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AttachmentList({ client, ids }: { client: FileClient; ids?: readonly string[] }) {
  if (!ids?.length) return null;
  return (
    <ul className="mt-2 grid gap-2">
      {ids.map((id) => (
        <li key={id}>
          <Attachment id={id} client={client} />
        </li>
      ))}
    </ul>
  );
}

export function Attachment({
  client,
  id,
  metadata,
}: {
  client: FileClient;
  id: string;
  metadata?: FileMetadata;
}) {
  const { t, locale } = useMessages();
  const meta = useQuery({
    queryKey: ["file", id],
    queryFn: ({ signal }) => client.metadata(id, signal),
    enabled: !metadata,
  });
  const [image, setImage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const file = metadata ?? meta.data;
  const mime = file?.mimeType;
  useEffect(() => {
    if (!mime?.startsWith("image/")) return;
    const abort = new AbortController();
    let url: string | undefined;
    void client
      .download(id, abort.signal)
      .then(async (response) => {
        const blob = await response.blob();
        if (!abort.signal.aborted && blob.type === mime) {
          url = URL.createObjectURL(blob);
          setImage(url);
        }
      })
      .catch(() => {});
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, id, mime]);

  async function download(file: FileMetadata) {
    setBusy(true);
    setFailed(false);
    try {
      const response = await client.download(id);
      saveDownloadedFile(await response.blob(), file.filename);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (meta.isError) return <div className="text-destructive">{t("attachment.unavailable")}</div>;
  if (!file) return null;
  return (
    <div className="grid justify-items-start gap-1 text-sm">
      {image && <img alt={file.filename} src={image} className="max-h-40 rounded-panel" />}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={() => void download(file)}
      >
        {attachmentDownload({ name: file.filename }, { locale })}
      </Button>
      <span className="text-muted-foreground">
        {attachmentFileInfo(
          { type: file.mimeType, size: Math.ceil(file.sizeBytes / 1024) },
          { locale },
        )}
      </span>
      {failed && (
        <span role="alert" className="text-destructive">
          {t("attachment.unavailable")}
        </span>
      )}
    </div>
  );
}

export function saveDownloadedFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
