import type { FilePage } from "../../bindings.gen.js";

// Bound automatic catch-up on a large or continuously changing directory.
// A reset is a fresh first page, never an extension of the previous ordering.
const maxCatchUpPages = 4;

export async function extendFilePage(
  previous: FilePage,
  load: (offset: number, cursor?: string) => Promise<FilePage>,
): Promise<FilePage> {
  const requested = previous.next;
  if (!requested) return previous;
  let page = previous;
  let restarted = false;
  for (let attempt = 0; page.next && attempt <= maxCatchUpPages; attempt++) {
    const next = await load(page.next, page.cursor);
    if (next.reset) {
      if (restarted) return next;
      restarted = true;
      page = next;
    } else {
      page = {
        ...next,
        limited: page.limited || next.limited,
        entries: [...page.entries, ...next.entries],
      };
    }
    if (page.next && page.next > requested) break;
  }
  return page;
}
