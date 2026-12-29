import { useEffect, useLayoutEffect, useState } from "react";
import {
  Desktop,
  type GitSummary,
  type State,
  type TaskIndex,
  type ProjectFile,
} from "../bindings.gen.js";
import { errorKey, preferred, savePreference } from "../i18n/index.js";
import { useProjectWork } from "./project-work.js";

export type FileLocation = {
  path: string;
  mode?: "preview" | "source" | "edit";
  filter?: string;
  query?: string;
  // Replacing a selection must never re-stamp coordinates from another view.
  selection?:
    | { kind: "file"; version: string }
    | { kind: "lines"; version: string; start: number; end: number; header?: number }
    | { kind: "records"; version: string; indices: number[] };
};
type FileTarget = Pick<FileLocation, "path" | "mode" | "query"> & {
  version?: string;
  start?: number;
  end?: number;
  header?: number;
};
export function fileLocation({
  path,
  mode,
  query,
  version,
  start,
  end,
  header,
}: FileTarget): FileLocation {
  const selection: FileLocation["selection"] = !version
    ? undefined
    : start
      ? { kind: "lines", version, start, end: end || start, header }
      : { kind: "file", version };
  return { path, mode, query, selection };
}
export type PanelTab = "context" | "files";
const emptyIndex: TaskIndex = {
  cursor: "",
  shared: false,
  running: false,
  paused: false,
  items: [],
  unread: 0,
  workspaceIds: [],
};

export function useProjectPanel(s: State | undefined, onSessionChanged?: () => void) {
  const [show, setShow] = useState(() => preferred("inspector") !== "hidden");
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 980px)").matches);
  const [drawer, setDrawer] = useState(false);
  const {
    prefix: key,
    records: edits,
    setRecords: setEdits,
    usage: editUsage,
  } = useProjectWork<{ file: ProjectFile; text: string }>(
    s,
    ({ file, text }) => file.text.length + text.length,
  );
  const [choice, setChoice] = useState<{ key: string; tab: PanelTab }>();
  const [selection, select] = useState<{ key: string; target: FileLocation }>();
  const [repository, setRepository] = useState<{ key: string; git?: GitSummary }>();
  const [activity, update] = useState<{ key: string; data: TaskIndex }>();
  const docKey = (path: string) => key + path;
  function edit(file: ProjectFile, text: string) {
    setEdits((old) => {
      const next = new Map(old);
      if (file.text === text) next.delete(docKey(file.path));
      else next.set(docKey(file.path), { file, text });
      return next;
    });
  }
  const revision = s?.revision;
  const project = s?.projectId;
  const offline = s?.account.status === "offline";
  useLayoutEffect(() => {
    const size = matchMedia("(max-width: 980px)");
    const resize = () => {
      setNarrow(size.matches);
      setDrawer(false);
    };
    size.addEventListener("change", resize);
    return () => size.removeEventListener("change", resize);
  }, []);
  useLayoutEffect(() => {
    setDrawer(false);
    select(undefined);
    setChoice(undefined);
  }, [key]);
  useEffect(() => {
    if (revision === undefined || !project) return;
    let active = true;
    void Desktop.gitSummary(revision).then(
      (git) => {
        if (active) setRepository({ key, git });
      },
      () => {
        if (active) setRepository({ key });
      },
    );
    return () => {
      active = false;
    };
  }, [revision, project, key]);
  useEffect(() => {
    if (offline || revision === undefined) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 250;
    let cursor = "";
    const follow = async () => {
      while (active) {
        try {
          const data = await Desktop.watchTasks(revision, cursor);
          if (!active) return;
          cursor = data.cursor;
          delay = 250;
          update((old) =>
            old?.key === key &&
            old.data.cursor === data.cursor &&
            old.data.shared === data.shared &&
            old.data.running === data.running &&
            old.data.paused === data.paused
              ? old
              : { key, data },
          );
        } catch (err) {
          if (active && errorKey(err) === "SESSION_CHANGED" && onSessionChanged) {
            onSessionChanged();
            return;
          }
          // Only the read is retried. Charged requests are never replayed.
          if (active) {
            retry = setTimeout(() => void follow(), delay);
            delay = Math.min(8000, delay * 2);
          }
          return;
        }
      }
    };
    void follow();
    return () => {
      active = false;
      clearTimeout(retry);
    };
  }, [offline, key, revision]);
  const index = !offline && activity?.key === key ? activity.data : emptyIndex;
  const git = repository?.key === key ? repository.git : undefined;
  const plain = !!project && repository?.key === key && !git;
  const tab = choice?.key === key ? choice.tab : plain ? "files" : "context";
  function setTab(tab: PanelTab) {
    setChoice({ key, tab });
  }
  function files(target?: FileTarget) {
    setTab("files");
    if (target) select({ key, target: fileLocation(target) });
    if (narrow) setDrawer(true);
    else setShow(true);
  }
  function toggle() {
    if (narrow) setDrawer((v) => !v);
    else
      setShow((v) => {
        savePreference("inspector", v ? "hidden" : "shown");
        return !v;
      });
  }
  return {
    git,
    plain,
    tab,
    setTab,
    files,
    target: selection?.key === key ? selection.target : undefined,
    position: (change: Partial<Omit<FileLocation, "path">>) => {
      select((old) =>
        old?.key === key && old.target.path === selection?.target.path
          ? { key, target: { ...old.target, ...change } }
          : old,
      );
    },
    edit,
    editUsage,
    buffer: (path: string) => edits.get(docKey(path)),
    unsaved: [...edits].filter(([k]) => !!key && k.startsWith(key)).map(([, v]) => v.file.path),
    back: () => select(undefined),
    visible: narrow ? drawer : show,
    narrow,
    toggle,
    closeDrawer: () => setDrawer(false),
    index,
  };
}
