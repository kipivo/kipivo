import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useLayoutEffect, useRef, type UIEvent } from "react";

const initialHeight = 448;
const overscanPixels = 240;
const pinThreshold = 32;
export const virtualRowThreshold = 80;

export type VirtualRowWindow = {
  start: number;
  end: number;
  before: number;
  after: number;
  measureRow?: (node: HTMLElement | null) => void;
};

export function useVirtualRows<Content extends HTMLElement = HTMLElement>({
  keys,
  estimate,
  virtual = keys.length > virtualRowThreshold,
  followEnd = false,
  startAtEnd = followEnd,
}: {
  keys: readonly (string | number)[];
  estimate: number;
  virtual?: boolean;
  followEnd?: boolean;
  startAtEnd?: boolean;
}) {
  "use no memo"; // TanStack Virtual keeps a mutable instance and publishes updates through its hook.

  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<Content>(null);
  const pinned = useRef(startAtEnd);
  const getItemKey = useCallback((index: number) => keys[index]!, [keys]);
  // oxlint-disable-next-line react/incompatible-library -- Only row window values and callbacks leave this hook.
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLElement>({
    count: keys.length,
    enabled: virtual,
    getScrollElement: () => viewport.current,
    getItemKey,
    estimateSize: () => estimate,
    overscan: Math.ceil(overscanPixels / estimate),
    initialRect: { width: 0, height: initialHeight },
    initialOffset: () =>
      viewport.current?.scrollTop ??
      (startAtEnd ? Math.max(0, keys.length * estimate - initialHeight) : 0),
    anchorTo: followEnd ? "end" : "start",
    // Keep key-based anchoring while leaving bottom-following to the explicit pin state.
    scrollEndThreshold: followEnd ? -1 : undefined,
  });
  const items = virtualizer.getVirtualItems();
  const total = virtualizer.getTotalSize();
  const viewportHeight = virtualizer.scrollRect?.height;
  const first = items[0];
  const last = items.at(-1);

  useLayoutEffect(() => {
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
      item.end <= (instance.scrollOffset ?? 0);
  }, [virtualizer]);

  // Follow the actual bottom even when the timeline is too small to virtualize.
  useLayoutEffect(() => {
    const area = viewport.current;
    if (followEnd && pinned.current && area) area.scrollTop = area.scrollHeight;
  }, [followEnd, keys, total, virtual, viewportHeight]);

  useLayoutEffect(() => {
    const area = viewport.current;
    if (!followEnd || !area || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(() => {
      if (pinned.current) area.scrollTop = area.scrollHeight;
    });
    resize.observe(area);
    if (content.current) resize.observe(content.current);
    return () => resize.disconnect();
  }, [followEnd]);

  const rowWindow: VirtualRowWindow = {
    start: first?.index ?? 0,
    end: virtual ? (last ? last.index + 1 : 0) : keys.length,
    before: Math.max(0, first?.start ?? 0),
    after: last ? total - last.end : total,
    measureRow: virtual ? virtualizer.measureElement : undefined,
  };
  return {
    ...rowWindow,
    first: virtualizer.range?.startIndex ?? 0,
    atEnd: virtualizer.scrollElement !== null && virtualizer.isAtEnd(),
    viewport,
    content,
    onScroll: followEnd
      ? ({ currentTarget }: UIEvent<HTMLDivElement>) => {
          const { scrollHeight, scrollTop, clientHeight } = currentTarget;
          pinned.current = scrollHeight - scrollTop - clientHeight <= pinThreshold;
        }
      : undefined,
    scrollTo: (index: number) =>
      virtualizer.scrollToIndex(index, { align: "start", behavior: "instant" }),
  };
}
