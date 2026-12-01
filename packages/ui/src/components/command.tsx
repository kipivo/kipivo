import { Combobox } from "@base-ui/react/combobox";
import { Dialog } from "@base-ui/react/dialog";
import { useRef, type RefObject } from "react";
import { Cancel01Icon, Icon, Search01Icon } from "../icons";
import { focus } from "./control-styles";
import { modalBackdrop } from "./dialog";

export interface CommandItem {
  id: string;
  label: string;
  detail?: string;
  detailMatches?: readonly [number, number][];
  target?: string;
}

export interface CommandGroup {
  label: string;
  items: readonly CommandItem[];
}

export function Command({
  open,
  onOpenChange,
  title,
  placeholder,
  closeLabel,
  status,
  empty,
  groups,
  returnFocus,
  onSelect,
  onQuery,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  placeholder: string;
  closeLabel: string;
  status?: string;
  empty: string;
  groups: readonly CommandGroup[];
  returnFocus: RefObject<HTMLElement | null>;
  onSelect: (item: CommandItem) => void;
  onQuery?: (query: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={modalBackdrop} />
        <Dialog.Popup
          initialFocus={input}
          finalFocus={returnFocus}
          className="fixed top-[min(15dvh,6rem)] left-1/2 z-50 grid max-h-[80dvh] w-[min(32rem,calc(100%-2rem))] -translate-x-1/2 grid-rows-[auto_auto_minmax(0,1fr)_auto] overflow-hidden rounded-panel border border-border bg-popover text-popover-foreground shadow-float motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-[.98] data-ending-style:opacity-0 data-starting-style:scale-[.98] data-starting-style:opacity-0"
        >
          <header className="flex items-center justify-between gap-2 px-4 pt-3 pb-2.5">
            <Dialog.Title className="text-sm font-semibold">{title}</Dialog.Title>
            <Dialog.Close
              aria-label={closeLabel}
              className={`grid size-8 place-items-center rounded-control text-muted-foreground hover:bg-muted ${focus}`}
            >
              <Icon icon={Cancel01Icon} size={17} aria-hidden />
            </Dialog.Close>
          </header>
          {open && (
            <Combobox.Root<CommandItem>
              inline
              open
              autoHighlight
              items={groups}
              itemToStringLabel={(item) => item.label}
              onInputValueChange={onQuery}
              filter={(item, query) =>
                !!item.target ||
                `${item.label} ${item.detail ?? ""}`
                  .toLocaleLowerCase()
                  .includes(query.trim().toLocaleLowerCase())
              }
              onValueChange={(item) => {
                if (item) onSelect(item);
              }}
            >
              <div className="relative mx-4 mb-3">
                <Icon
                  icon={Search01Icon}
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Combobox.Input
                  ref={input}
                  aria-label={placeholder}
                  placeholder={placeholder}
                  className={`w-full min-w-0 rounded-control border border-input bg-card py-2 pr-3 pl-10 text-base placeholder:text-muted-foreground ${focus}`}
                />
              </div>
              <div className="min-h-0 overflow-y-auto overscroll-contain border-t border-border p-2">
                <Combobox.Empty className="px-2 py-3 text-sm text-muted-foreground empty:hidden">
                  {status ?? empty}
                </Combobox.Empty>
                <Combobox.List>
                  {(group: CommandGroup) => (
                    <Combobox.Group
                      key={group.label}
                      items={group.items}
                      className="mb-1 last:mb-0"
                    >
                      <Combobox.GroupLabel className="px-2 py-1 text-xs font-semibold text-muted-foreground">
                        {group.label}
                      </Combobox.GroupLabel>
                      <Combobox.Collection>
                        {(item: CommandItem) => (
                          <Combobox.Item
                            key={item.id}
                            value={item}
                            className="flex min-h-9 cursor-pointer flex-wrap items-baseline gap-x-2 rounded-control px-2 py-1.5 text-sm wrap-anywhere data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                          >
                            {item.label}
                            {item.detail && (
                              <span className="text-xs text-muted-foreground">
                                {item.detailMatches?.length
                                  ? item.detailMatches.map(([start, end], index) => (
                                      <span key={start}>
                                        {item.detail!.slice(
                                          item.detailMatches![index - 1]?.[1] ?? 0,
                                          start,
                                        )}
                                        <mark className="bg-accent text-foreground">
                                          {item.detail!.slice(start, end)}
                                        </mark>
                                        {index === item.detailMatches!.length - 1 &&
                                          item.detail!.slice(end)}
                                      </span>
                                    ))
                                  : item.detail}
                              </span>
                            )}
                          </Combobox.Item>
                        )}
                      </Combobox.Collection>
                    </Combobox.Group>
                  )}
                </Combobox.List>
              </div>
              {status && (
                <p
                  role="status"
                  className="border-t border-border px-4 py-2 text-xs text-muted-foreground"
                >
                  {status}
                </p>
              )}
            </Combobox.Root>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
