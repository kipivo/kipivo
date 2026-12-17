import type { ConversationClient } from "../chat/bridge";

export const PAGE_SIZE = 50;
const HINT_DELAY_MS = 150;
const BACKGROUND_REFRESH_MS = 3000;

type ListClient = Pick<ConversationClient, "listConversations" | "subscribeConversationChanges">;
type Page = Awaited<ReturnType<ListClient["listConversations"]>>;

// Subscribe before reading. Coalesce a burst into one read and allow one
// trailing read for hints received in flight. Poll only while a background
// run is visible or a background read needs recovery.
export function watchConversationList(
  gateway: ListClient,
  foreground: string | undefined,
  accept: (page: Page) => void,
  failed: () => void,
  target: EventTarget = window,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let version = 0;
  let busy = false;
  let queued = false;
  let loaded = false;

  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), delay);
  }
  function wake() {
    if (signal.aborted || queued) return;
    queued = true;
    if (!busy) schedule(HINT_DELAY_MS);
  }
  async function refresh() {
    if (signal.aborted) return;
    clearTimeout(timer);
    queued = false;
    busy = true;
    const request = version;
    let background = false;
    try {
      const page = await gateway.listConversations({ limit: PAGE_SIZE }, signal);
      if (signal.aborted || request !== version) return;
      accept(page);
      loaded = true;
      background = page.items.some((item) => item.id !== foreground && item.activeStatus);
    } catch {
      if (signal.aborted || request !== version) return;
      if (loaded) background = true;
      else failed();
    } finally {
      busy = false;
      if (!signal.aborted) {
        if (queued) schedule(HINT_DELAY_MS);
        else if (background) schedule(BACKGROUND_REFRESH_MS);
      }
    }
  }

  const off = gateway.subscribeConversationChanges(wake);
  target.addEventListener("focus", wake);
  target.addEventListener("online", wake);
  queueMicrotask(() => void refresh());
  return {
    invalidate() {
      // A local create/delete was already applied while this read was pending.
      version++;
      if (busy) wake();
    },
    stop() {
      controller.abort();
      off();
      clearTimeout(timer);
      target.removeEventListener("focus", wake);
      target.removeEventListener("online", wake);
    },
  };
}
