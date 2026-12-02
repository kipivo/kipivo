import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { UnifiedDiffFile } from "@kipivo/protocol";
import { useMemo } from "react";

type Folder = {
  folders: Map<string, Folder>;
  files: { index: number; name: string; path: string; file: UnifiedDiffFile }[];
};
const folder = (): Folder => ({ folders: new Map(), files: [] });

function buildTree(files: readonly UnifiedDiffFile[], unnamed: string) {
  const root = folder();
  files.forEach((file, index) => {
    const path = file.newPath ?? file.oldPath ?? unnamed;
    const segments = path.split("/");
    const name = segments.pop() ?? path;
    let parent = root;
    for (const segment of segments) {
      let child = parent.folders.get(segment);
      if (!child) {
        child = folder();
        parent.folders.set(segment, child);
      }
      parent = child;
    }
    parent.files.push({ index, name, path, file });
  });
  return root;
}

function DiffStats({ file }: { file: UnifiedDiffFile }) {
  const { t } = useLocale();
  return (
    <span className="flex shrink-0 gap-1.5 font-mono text-xs tabular-nums">
      <span className="text-success">
        <span className="sr-only">{t(m.reviewAdditions)} </span>+{file.additions}
      </span>
      <span className="text-destructive">
        <span className="sr-only">{t(m.reviewDeletions)} </span>−{file.deletions}
      </span>
    </span>
  );
}

export function DiffFileTree({
  files,
  selected,
  onSelect,
}: {
  files: readonly UnifiedDiffFile[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  const { t } = useLocale();
  const unnamed = t(m.reviewDiff);
  const tree = useMemo(() => buildTree(files, unnamed), [files, unnamed]);
  const selectedPath = files[selected]?.newPath ?? files[selected]?.oldPath ?? unnamed;
  return (
    <nav
      aria-label={t(m.mobileChangedFiles)}
      className="min-w-0 bg-sidebar text-sidebar-foreground"
    >
      <details open>
        <summary className="cursor-pointer px-3 py-3 text-xs font-semibold focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-primary">
          {t(m.mobileChangedFiles)}{" "}
          <span className="font-mono text-muted-foreground">{files.length}</span>
        </summary>
        <div className="max-h-44 overflow-auto px-2 pb-2 lg:max-h-[27rem]">
          <FolderEntries
            folder={tree}
            selected={selected}
            selectedPath={selectedPath}
            onSelect={onSelect}
          />
        </div>
      </details>
    </nav>
  );
}

function FolderEntries({
  folder,
  prefix = "",
  selected,
  selectedPath,
  onSelect,
}: {
  folder: Folder;
  prefix?: string;
  selected: number;
  selectedPath: string;
  onSelect: (index: number) => void;
}) {
  return (
    <ul className="min-w-0 space-y-0.5">
      {[...folder.folders].map(([name, child]) => {
        const path = `${prefix}${name}/`;
        return (
          <li key={name}>
            <details open={selectedPath.startsWith(path)}>
              <summary className="cursor-pointer wrap-anywhere rounded-control px-1.5 py-1.5 font-mono text-xs text-muted-foreground hover:bg-card focus-visible:outline focus-visible:outline-primary">
                {name}/
              </summary>
              <div className="ml-2.5 border-l border-border pl-1.5">
                <FolderEntries
                  folder={child}
                  prefix={path}
                  selected={selected}
                  selectedPath={selectedPath}
                  onSelect={onSelect}
                />
              </div>
            </details>
          </li>
        );
      })}
      {folder.files.map(({ index, name, path, file }) => (
        <li key={index}>
          <button
            type="button"
            title={path}
            aria-current={selected === index ? "true" : undefined}
            onClick={() => onSelect(index)}
            className="flex min-h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-control px-1.5 text-left hover:bg-card focus-visible:outline focus-visible:outline-primary aria-[current=true]:bg-sidebar-accent aria-[current=true]:font-semibold aria-[current=true]:text-sidebar-primary"
          >
            <span className="truncate font-mono text-xs">{name}</span>
            <DiffStats file={file} />
          </button>
        </li>
      ))}
    </ul>
  );
}
