import { cn } from "@voidmix/ui";
import { Dialog } from "@voidmix/ui/components/dialog";
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface SettingsNavItem<T extends string = string> {
  id: T;
  label: string;
  group?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  keywords?: readonly string[];
}

export interface SettingsModalProps<T extends string = string> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  closeLabel: string;
  searchPlaceholder: string;
  emptySearchText: string;
  items: readonly SettingsNavItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
  activeTitle?: ReactNode;
  children: ReactNode;
}

export function filterSettingsNavItems<T extends string>(
  items: readonly SettingsNavItem<T>[],
  rawQuery: string,
): readonly SettingsNavItem<T>[] {
  const term = rawQuery.trim().toLowerCase();
  if (!term) return items;
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(term) ||
      Boolean(item.group?.toLowerCase().includes(term)) ||
      Boolean(item.keywords?.some((kw) => kw.toLowerCase().includes(term))),
  );
}

export function SettingsModal<T extends string = string>({
  open,
  onOpenChange,
  title,
  closeLabel,
  searchPlaceholder,
  emptySearchText,
  items,
  activeId,
  onSelect,
  activeTitle,
  children,
}: SettingsModalProps<T>) {
  const [query, setQuery] = useState("");
  const tabRefs = useRef(new Map<T, HTMLButtonElement>());
  const panelRef = useRef<HTMLDivElement>(null);

  const filteredItems = useMemo(() => filterSettingsNavItems(items, query), [items, query]);

  const activeItem = items.find((item) => item.id === activeId) ?? items[0];
  const heading = activeTitle ?? activeItem?.label ?? title;
  const panelId = `settings-modal-panel-${activeId}`;

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (filteredItems.length === 0) return;
    let nextIndex = -1;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      nextIndex = (index + 1) % filteredItems.length;
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      nextIndex = (index - 1 + filteredItems.length) % filteredItems.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = filteredItems.length - 1;
    }
    if (nextIndex < 0) return;
    event.preventDefault();
    const next = filteredItems[nextIndex];
    if (!next) return;
    onSelect(next.id);
    tabRefs.current.get(next.id)?.focus();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery("");
        onOpenChange(next);
      }}
      title={title}
      initialFocus={panelRef}
      closeButton={false}
      width="min(55rem, calc(100vw - 1.5rem))"
      className="max-h-[min(42rem,calc(100dvh-1.5rem))]! overflow-hidden rounded-2xl border border-line bg-surface p-0! text-ink shadow-[0_28px_84px_-22px_rgba(15,17,21,0.34)] outline-none! sm:p-0! dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_32px_92px_-20px_rgba(0,0,0,0.88)] [&>div:first-child]:sr-only [&>div:nth-child(2)]:mt-0! [&>div:nth-child(2)]:h-full"
    >
      <div className="flex max-h-[min(42rem,calc(100dvh-1.5rem))] min-h-0 flex-col md:h-[min(40.5rem,calc(100dvh-2.5rem))] md:flex-row">
        {/* Left search + grouped navigation rail */}
        <div className="flex shrink-0 flex-col border-b border-line bg-canvas/90 md:w-56 md:border-r md:border-b-0 dark:bg-canvas/60">
          <div className="p-3 pb-2">
            <div className="flex h-9 items-center gap-2 rounded-xl border border-line bg-surface px-3 text-[13px] text-ink transition-colors focus-within:border-ink/35">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.85"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="shrink-0 text-secondary"
              >
                <circle cx="11" cy="11" r="7.5" />
                <path d="m20 20-3.6-3.6" />
              </svg>
              <input
                type="search"
                value={query}
                aria-label={searchPlaceholder}
                placeholder={searchPlaceholder}
                onChange={(event) => {
                  const nextQuery = event.target.value;
                  setQuery(nextQuery);
                  if (!nextQuery.trim()) return;
                  const matches = filterSettingsNavItems(items, nextQuery);
                  if (matches.length > 0 && !matches.some((item) => item.id === activeId)) {
                    onSelect(matches[0]!.id);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query) {
                    event.preventDefault();
                    event.stopPropagation();
                    setQuery("");
                  }
                }}
                className="h-full min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-[13px] text-ink outline-none placeholder:text-secondary [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button
                  type="button"
                  aria-label={closeLabel}
                  onClick={() => setQuery("")}
                  className="grid size-4.5 shrink-0 cursor-pointer place-items-center rounded-full text-secondary hover:bg-hover hover:text-ink"
                >
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <p className="px-4 py-3 text-xs text-secondary">{emptySearchText}</p>
          ) : (
            <div
              role="tablist"
              aria-label={title}
              className="flex gap-1 overflow-x-auto px-3 pt-0.5 pb-2.5 no-scrollbar md:flex-1 md:flex-col md:gap-0.5 md:overflow-y-auto md:px-2.5 md:py-2"
            >
              {filteredItems.map((item, index) => {
                const active = item.id === activeId;
                const showGroup = item.group && filteredItems[index - 1]?.group !== item.group;
                return (
                  <div key={item.id} className="shrink-0 md:w-full">
                    {showGroup && (
                      <div
                        aria-hidden="true"
                        className={cn(
                          "hidden px-2.5 pb-1 text-[11.5px] font-medium text-secondary md:block",
                          index === 0 ? "pt-1" : "pt-4",
                        )}
                      >
                        {item.group}
                      </div>
                    )}
                    <button
                      ref={(node) => {
                        if (node) tabRefs.current.set(item.id, node);
                        else tabRefs.current.delete(item.id);
                      }}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-controls={panelId}
                      tabIndex={active ? 0 : -1}
                      onKeyDown={(event) => handleTabKeyDown(event, index)}
                      onClick={() => onSelect(item.id)}
                      className={cn(
                        "flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] outline-none transition-colors focus-visible:bg-hover focus-visible:text-ink focus-visible:shadow-[inset_0_0_0_1px_var(--color-border)] md:w-full",
                        active
                          ? "bg-hover font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line)]"
                          : "text-secondary hover:bg-hover/65 hover:text-ink",
                      )}
                    >
                      {item.icon && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "shrink-0 [&_svg]:size-4",
                            active ? "text-ink" : "text-secondary",
                          )}
                        >
                          {item.icon}
                        </span>
                      )}
                      <span className="whitespace-nowrap md:min-w-0 md:flex-1 md:truncate">
                        {item.label}
                      </span>
                      {item.badge}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right detail pane */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
          <div className="flex shrink-0 items-center justify-between gap-4 px-5 pt-4 pb-2.5 sm:px-7 sm:pt-5">
            <h2 className="min-w-0 truncate text-lg font-semibold tracking-[-0.02em] text-ink">
              {heading}
            </h2>
            <button
              type="button"
              aria-label={closeLabel}
              title={closeLabel}
              onClick={() => onOpenChange(false)}
              className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full border border-line bg-canvas/70 text-secondary outline-none transition-colors hover:border-ink/20 hover:bg-hover hover:text-ink focus-visible:border-ink/35 focus-visible:bg-hover focus-visible:text-ink"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div
            ref={panelRef}
            id={panelId}
            role="tabpanel"
            tabIndex={-1}
            aria-label={typeof heading === "string" ? heading : title}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-6 outline-none sm:px-7 sm:pb-7"
          >
            {children}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

export function ThemeThumb({ kind }: { kind: "light" | "dark" | "system" }) {
  if (kind === "light") {
    return (
      <svg width="42" height="26" viewBox="0 0 42 26" fill="none" aria-hidden="true">
        <rect x="0.5" y="0.5" width="41" height="25" rx="4.5" fill="#FAFAFA" stroke="#D4D4D8" />
        <rect x="1" y="1" width="11" height="24" rx="4" fill="#F1F0ED" />
        <rect x="15" y="5" width="18" height="2.5" rx="1.25" fill="#27272A" fillOpacity="0.65" />
        <rect x="15" y="10.5" width="22" height="5" rx="2" fill="#FFFFFF" stroke="#E4E4E7" />
        <rect x="15" y="18" width="14" height="3.5" rx="1.75" fill="#18181B" />
      </svg>
    );
  }
  if (kind === "dark") {
    return (
      <svg width="42" height="26" viewBox="0 0 42 26" fill="none" aria-hidden="true">
        <rect x="0.5" y="0.5" width="41" height="25" rx="4.5" fill="#14161B" stroke="#3F3F46" />
        <rect x="1" y="1" width="11" height="24" rx="4" fill="#0B0C10" />
        <rect x="15" y="5" width="18" height="2.5" rx="1.25" fill="#F4F4F5" fillOpacity="0.72" />
        <rect x="15" y="10.5" width="22" height="5" rx="2" fill="#1E2028" stroke="#2E323D" />
        <rect x="15" y="18" width="14" height="3.5" rx="1.75" fill="#F4F4F5" />
      </svg>
    );
  }
  return (
    <svg width="42" height="26" viewBox="0 0 42 26" fill="none" aria-hidden="true">
      <rect x="0.5" y="0.5" width="41" height="25" rx="4.5" fill="#FAFAFA" stroke="#A1A1AA" />
      <path d="M21 1H37.5C39.7 1 41 2.3 41 4.5V21.5C41 23.7 39.7 25 37.5 25H21V1Z" fill="#14161B" />
      <rect x="4" y="6" width="12" height="2.5" rx="1.25" fill="#27272A" fillOpacity="0.6" />
      <rect x="4" y="12" width="13" height="5" rx="2" fill="#FFFFFF" stroke="#E4E4E7" />
      <rect x="25" y="6" width="12" height="2.5" rx="1.25" fill="#F4F4F5" fillOpacity="0.75" />
      <rect x="24" y="12" width="13" height="5" rx="2" fill="#1E2028" stroke="#3F3F46" />
    </svg>
  );
}

export function SettingsGroup({
  title,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("mt-6 first:mt-1", className)}>
      {(title || action) && (
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 px-0.5">
          {title && (
            <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-ink">{title}</h3>
          )}
          {action}
        </div>
      )}
      <div className="divide-y divide-line rounded-xl border border-line bg-canvas/65 dark:bg-hover/40">
        {children}
      </div>
    </section>
  );
}

export function SettingsItemRow({
  label,
  htmlFor,
  description,
  children,
  align = "center",
  className,
}: {
  label: ReactNode;
  htmlFor?: string;
  description?: ReactNode;
  children?: ReactNode;
  align?: "center" | "start";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col justify-between gap-2.5 px-4 py-3.5 sm:flex-row sm:gap-6",
        align === "center" ? "sm:items-center" : "sm:items-start",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="block text-[13.5px] font-medium text-ink">
            {label}
          </label>
        ) : (
          <div className="text-[13.5px] font-medium text-ink">{label}</div>
        )}
        {description && (
          <p className="mt-0.5 text-xs leading-relaxed text-secondary">{description}</p>
        )}
      </div>
      {children !== undefined && (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          {children}
        </div>
      )}
    </div>
  );
}
