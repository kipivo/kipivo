import { useEffect, useState } from "react";
import { Desktop, type FilePage, type FileQuery } from "../../bindings.gen.js";
import { errorKey } from "../../i18n/index.js";
import { extendFilePage } from "./file-page.js";

type Result = { key: string; page?: FilePage; error?: ReturnType<typeof errorKey> };
export function useFilePage(revision: number, query: FileQuery | undefined, refresh = 0) {
  const [result, set] = useState<Result>();
  const key = JSON.stringify([revision, query, refresh]);
  const [pending, setPending] = useState<FilePage>();
  const enabled = !!query;
  useEffect(() => {
    set(undefined);
    setPending(undefined);
    if (!query) return;
    let current = true;
    const load = () => {
      void Desktop.projectFiles(revision, query).then(
        (page) => {
          if (current) set({ key, page });
        },
        (e) => {
          if (current) set({ key, error: errorKey(e) });
        },
      );
    };
    const timer = window.setTimeout(
      load,
      query.mode === "name" || query.mode === "content" || query.mode === "symbol" ? 180 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);
  const data = result?.key === key ? result : undefined;
  const page = data?.page;
  const more = !!page && pending === page;
  async function next() {
    if (!query || more || !page?.next) return;
    setPending(page);
    try {
      const combined = await extendFilePage(page, (offset, cursor) =>
        Desktop.projectFiles(revision, { ...query, offset, cursor }),
      );
      // Only the exact page that requested this continuation may consume it.
      set((last) => (last?.page === page ? { key, page: combined } : last));
    } catch (reason) {
      set((last) => (last?.page === page ? { key, error: errorKey(reason) } : last));
    } finally {
      setPending((active) => (active === page ? undefined : active));
    }
  }
  return { page, error: data?.error, loading: enabled && !data, next, more };
}
