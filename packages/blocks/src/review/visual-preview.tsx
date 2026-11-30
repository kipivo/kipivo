import type { KipivoClient } from "@kipivo/client/react";
import { maxPreviewAssetBytes, previewAssetMime, visualPreviewManifest } from "@kipivo/protocol";
import { useEffect, useState } from "react";
import { useMessages } from "../shared";

type FileClient = KipivoClient["files"];

export function VisualPreview({ content, files }: { content: string; files: FileClient }) {
  const { t } = useMessages();
  const [index, setIndex] = useState(0);
  const report = readManifest(content);
  const selected = report?.items[index] ?? report?.items[0];
  if (!report || !selected) return null;
  return (
    <section className="grid min-w-0 gap-3 rounded-control border border-line p-3">
      <h3 className="text-sm font-semibold">{t("review.visualPreview")}</h3>
      {report.items.length > 1 ? (
        <select
          aria-label={t("review.visualPreview")}
          className="max-w-full rounded-control border border-line bg-panel p-1 text-sm"
          value={report.items[index] ? index : 0}
          onChange={(event) => setIndex(Number(event.target.value))}
        >
          {report.items.map((item, position) => (
            <option key={position} value={position}>
              {item.label}
            </option>
          ))}
        </select>
      ) : (
        <p className="text-sm wrap-anywhere text-muted-foreground">{selected.label}</p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <PreviewImage
          key={`before-${selected.beforeFileId}`}
          fileId={selected.beforeFileId}
          label={t("review.previewBefore")}
          files={files}
        />
        <PreviewImage
          key={`after-${selected.afterFileId}`}
          fileId={selected.afterFileId}
          label={t("review.previewAfter")}
          files={files}
        />
      </div>
    </section>
  );
}

function PreviewImage({
  fileId,
  label,
  files,
}: {
  fileId?: string;
  label: string;
  files: FileClient;
}) {
  const { t } = useMessages();
  const [result, setResult] = useState<{ fileId: string; url?: string }>();
  const current = result?.fileId === fileId ? result : undefined;
  useEffect(() => {
    if (!fileId) return;
    const abort = new AbortController();
    let url: string | undefined;
    async function load(id: string) {
      const file = await files.metadata(id, abort.signal);
      if (
        file.kind !== "preview_asset" ||
        !previewAssetMime.safeParse(file.mimeType).success ||
        file.sizeBytes > maxPreviewAssetBytes
      )
        throw new Error("Invalid preview metadata");
      const response = await files.download(id, abort.signal);
      const blob = await response.blob();
      if (blob.type !== file.mimeType || blob.size !== file.sizeBytes)
        throw new Error("Invalid preview bytes");
      if (abort.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setResult({ fileId: id, url });
    }
    void load(fileId).catch(() => {
      if (!abort.signal.aborted) setResult({ fileId });
    });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [files, fileId]);
  return (
    <figure className="grid min-w-0 gap-2">
      <figcaption className="text-xs font-semibold text-muted-foreground">{label}</figcaption>
      <div className="grid min-h-24 place-items-center rounded-control bg-raised p-1">
        {current?.url ? (
          <img src={current.url} alt={label} className="max-h-80 w-full object-contain" />
        ) : (
          <p className="p-2 text-center text-xs text-muted-foreground">
            {t(!fileId || current ? "review.previewUnavailable" : "mobile.loading")}
          </p>
        )}
      </div>
    </figure>
  );
}

function readManifest(content: string) {
  try {
    return visualPreviewManifest.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
}
