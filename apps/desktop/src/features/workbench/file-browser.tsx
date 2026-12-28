import {
  ChevronDown,
  ChevronRight,
  Clock3,
  File,
  Folder,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useState } from "react";
import type { Workspace } from "../../app/controller.js";
import type { FileEntry } from "../../bindings.gen.js";
import { FileDocument } from "./file-document.js";
import { useFilePage } from "./use-file-page.js";

type PageProps = {
  app: Workspace;
  refresh: number;
  directory?: string;
  search?: string;
  recent?: boolean;
  depth?: number;
};

function FileRow({
  app,
  entry,
  refresh,
  depth = 0,
  recent,
  search,
}: PageProps & { entry: FileEntry }) {
  const [expanded, setExpanded] = useState(false);
  const { t, projectPanel } = app;
  const label = entry.path.split("/").at(-1);
  const parents = entry.path.slice(0, -(label?.length ?? 0));
  const directory = !!entry.directory;
  return (
    <li>
      <button
        type="button"
        className="file-row"
        title={entry.path}
        aria-expanded={directory ? expanded : undefined}
        style={{ paddingInlineStart: 8 + Math.min(depth, 6) * 12 }}
        onClick={() => {
          if (directory) setExpanded(!expanded);
          else
            projectPanel.files({
              path: entry.path,
              version: entry.version,
              start: entry.line,
              end: entry.line,
              query: entry.line ? search : undefined,
            });
        }}
      >
        {directory ? expanded ? <ChevronDown /> : <ChevronRight /> : null}
        {directory ? <Folder /> : <File />}
        <span>
          <strong>
            {label}
            {entry.line ? <small> · {t.files.line(entry.line)}</small> : null}
          </strong>
          {entry.excerpt && <span className="file-excerpt">{entry.excerpt}</span>}
          {(search || recent) && parents && <small>{parents}</small>}
        </span>
        {recent && entry.modified ? (
          <time>
            {new Date(entry.modified).toLocaleDateString(app.locale, {
              month: "numeric",
              day: "numeric",
            })}
          </time>
        ) : null}
      </button>
      {directory && expanded && (
        <FileList app={app} directory={entry.path} depth={depth + 1} refresh={refresh} />
      )}
    </li>
  );
}

type SearchMode = "name" | "content" | "symbol";
function FileList(props: PageProps & { mode?: SearchMode; respectIgnore?: boolean }) {
  const { app, search, mode, depth, refresh, directory, recent } = props;
  const { t, state } = app;
  const { page, error, loading, next, more } = useFilePage(
    state.revision,
    {
      mode: recent ? "recent" : search ? (mode ?? "name") : "directory",
      directory,
      query: search,
      respectIgnore: mode === "symbol" || (mode === "content" && props.respectIgnore),
    },
    refresh,
  );
  if (error)
    return (
      <div className="file-empty" role="alert">
        {t.errors[error]}
      </div>
    );
  if (loading || !page)
    return (
      <div className="file-empty" role="status">
        {t.working}
      </div>
    );
  const entries = recent ? page.entries.slice(0, 5) : page.entries;
  return (
    <>
      {!entries.length ? (
        <div className="file-empty">{search ? t.files.noMatches : t.files.emptyFolder}</div>
      ) : (
        <ul className="explorer-list">
          {entries.map((entry, i) => (
            <FileRow
              key={search ? entry.path + ":" + (entry.line ?? "") + ":" + i : entry.path}
              entry={entry}
              {...props}
            />
          ))}
        </ul>
      )}
      {page.more && !recent && (
        <button className="file-more" disabled={more} onClick={() => void next()}>
          {more ? t.working : t.files.more}
        </button>
      )}
      {page.limited && !depth && <small className="file-empty">{t.files.limited}</small>}
    </>
  );
}

export function FileBrowser({ app }: { app: Workspace }) {
  const { t, projectPanel } = app;
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<SearchMode>("name");
  const [includeIgnored, setIncludeIgnored] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const term = query.trim();
  const target = projectPanel.target;
  return (
    <div className="file-browser">
      <div className="file-explorer" hidden={!!target}>
        <div className="file-tools">
          <label className="file-search">
            <Search />
            <input
              aria-label={mode === "symbol" ? t.files.findSymbol : t.files.find}
              placeholder={mode === "symbol" ? t.files.findSymbol : t.files.find}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  e.preventDefault();
                  setQuery("");
                }
              }}
            />
            {query && (
              <button className="icon small" aria-label={t.clear} onClick={() => setQuery("")}>
                <X />
              </button>
            )}
          </label>
          <button
            className="icon small"
            aria-label={t.refresh}
            title={t.refresh}
            onClick={() => setRefresh((v) => v + 1)}
          >
            <RefreshCw />
          </button>
        </div>
        <div className="file-modes" role="group" aria-label={t.files.find}>
          {(["name", "content", "symbol"] as const).map((kind) => (
            <button
              key={kind}
              data-test={`file-mode-${kind}`}
              aria-pressed={mode === kind}
              onClick={() => setMode(kind)}
            >
              {kind === "name"
                ? t.files.byName
                : kind === "symbol"
                  ? t.files.bySymbol
                  : t.files.byBody}
            </button>
          ))}
        </div>
        {mode === "content" && (
          <label className="file-scope">
            <input
              type="checkbox"
              checked={includeIgnored}
              onChange={(event) => setIncludeIgnored(event.target.checked)}
            />
            {t.files.includeIgnored}
          </label>
        )}
        <div className="file-page">
          {!term && projectPanel.unsaved.length > 0 && (
            <>
              <div className="section-heading">{t.files.unsaved}</div>
              <ul className="explorer-list">
                {projectPanel.unsaved.map((path) => (
                  <FileRow key={path} app={app} entry={{ path }} refresh={refresh} search={path} />
                ))}
              </ul>
            </>
          )}
          {!term && projectPanel.plain && (
            <>
              <div className="section-heading">
                <Clock3 />
                {t.files.recent}
              </div>
              <FileList app={app} refresh={refresh} recent />
            </>
          )}
          {!term && (
            <div className="section-heading">
              <Folder />
              {app.state.project}
            </div>
          )}
          <FileList
            app={app}
            search={term || undefined}
            mode={mode}
            respectIgnore={!includeIgnored}
            refresh={refresh}
          />
        </div>
      </div>
      {target && <FileDocument key={target.path} app={app} target={target} />}
    </div>
  );
}
