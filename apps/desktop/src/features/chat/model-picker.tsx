import { useTranslations } from "@kipivo/i18n/desktop";
import { MotionRoot, Popover } from "@kipivo/ui";
import { Check, FileSearch, Plug, Plus, Search, Star, Zap } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  effortNames,
  matchesModel,
  modelKey,
  providerName,
  selectModel,
  sourceKey,
  type ChatModel,
  type ModelSelection,
} from "../../lib/agent.ts";
import AccessMenu, { type AccessProps } from "./access-menu.tsx";
import { ModelIcon } from "./model-icon.tsx";
import { groupSources, ModelSources } from "./model-sources.tsx";

type Props = {
  models: ChatModel[];
  refreshing: boolean;
  refreshModels: () => Promise<void>;
  selection: ModelSelection;
  onChange: (selection: ModelSelection, shareHistory?: boolean) => void;
  needsHistoryConsent: (model: ChatModel) => boolean;
  hasHistory: boolean;
  permissions: AccessProps;
};

const favoriteKey = "kipivo.favoriteModels";
const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

function loadFavorites(): Set<string> {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(favoriteKey) ?? "[]");
    if (Array.isArray(list)) return new Set(list.filter((key) => typeof key === "string"));
  } catch {
    // The picker also works without persistent storage.
  }
  return new Set();
}

function shortName(name: string) {
  return name.replace(/^GPT-(\d[\d.]*)(?:-| |$)/, "$1 ").trim();
}

function useLabels() {
  const t = useTranslations("app");
  function name(model: ChatModel) {
    if (model.name) return model.name;
    if (model.kind === "pi") return t("models.local");
    if (model.kind === "acp") return t("models.external");
    return t("models.primary");
  }
  function source(model: ChatModel) {
    if (model.kind === "pi" && model.provider === "openai-codex")
      return "OpenAI · " + t("models.local");
    return providerName(model) || name(model);
  }
  return { t, name, source };
}

function Permissions({
  selection: { model },
  permissions,
  compact = false,
}: Pick<Props, "selection" | "permissions"> & { compact?: boolean }) {
  const t = useTranslations("app");
  if (model.kind === "codex") return <AccessMenu {...permissions} compact={compact} />;
  const Icon = model.kind === "pi" ? FileSearch : Plug;
  const label = t(model.kind === "pi" ? "piTools" : "external");
  return (
    <span className="flex min-h-8 items-center gap-1.5 px-1.5 text-xs text-secondary" title={label}>
      <Icon size={15} />
      <span className={compact ? "sr-only" : undefined}>{label}</span>
    </span>
  );
}

export default function ModelPicker(props: Props) {
  const { selection, permissions } = props;
  const { t, name, source } = useLabels();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const popupId = useId();
  const ambiguous = props.models.some(
    (item) =>
      sourceKey(item) !== sourceKey(selection.model) && name(item) === name(selection.model),
  );
  const label =
    shortName(name(selection.model)) + (ambiguous ? " · " + source(selection.model) : "");
  const effort = selection.effort && effortNames[selection.effort];
  const description = [label, effort, selection.fast && t("models.fast")].filter(Boolean).join(" ");
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  return (
    // Sliding menu rows overflow horizontally and WebKit can pause them when the window blurs.
    <MotionRoot reducedMotion="always">
      <button
        type="button"
        disabled={permissions.disabled}
        className="tool min-w-0 gap-1.25 px-1.5 text-ink aria-expanded:bg-hover disabled:opacity-60 [&>svg]:size-4"
        ref={trigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        aria-label={t("models.current", { name: description })}
        title={description}
        // The anchored popover may dismiss on pointer down, before the click.
        onPointerDown={() => {
          wasOpen.current = open;
        }}
        onClick={(event) => setOpen(event.detail === 0 ? !open : !wasOpen.current)}
      >
        <ModelIcon model={selection.model} />
        <span className="truncate">{label}</span>
        {effort && <span className="font-normal text-secondary max-[540px]:hidden">{effort}</span>}
        {selection.fast && <Zap className="fill-current text-amber-500" />}
      </button>
      <Permissions selection={selection} permissions={permissions} compact />
      {open && (
        <Popover
          open
          anchor={trigger}
          id={popupId}
          aria-label={t("models.choose")}
          onClose={() => setOpen(false)}
          side="top"
          align="end"
          offset={7}
          width="min(34.5rem, 100vw - 1.5rem)"
          unstyled
          focusOnOpen={false}
          className={`flex ${props.hasHistory ? "h-[min(24.5rem,var(--available-height))]" : "h-[min(24.5rem,50dvh+3rem,var(--available-height))]"} flex-col overflow-hidden rounded-[10px] border border-line bg-surface text-sm text-ink shadow-[0_12px_40px_-10px_#0004,0_3px_8px_#00000009] data-open:opacity-100! data-closed:invisible [&_button:focus-visible]:-outline-offset-2`}
        >
          <Panel {...props} close={close} />
        </Popover>
      )}
    </MotionRoot>
  );
}

function Panel({
  models,
  refreshing,
  refreshModels,
  selection,
  onChange,
  needsHistoryConsent,
  permissions,
  close,
}: Props & { close: () => void }) {
  const { t, name, source } = useLabels();
  const { model, effort, fast } = selection;
  const [favorites, setFavorites] = useState(loadFavorites);
  const [filter, setFilter] = useState(sourceKey(model));
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [pending, setPending] = useState<ChatModel | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sources = groupSources(models, source);
  const active =
    filter === "favorites" || sources.has(filter)
      ? filter
      : sourceKey(models.find((item) => item.kind === model.kind) ?? model);
  const looking = query.trim().toLowerCase();
  const results = models.filter((item) =>
    looking
      ? matchesModel(item, looking, [name(item), source(item)])
      : active === "favorites"
        ? favorites.has(modelKey(item))
        : active === sourceKey(item),
  );
  const visible =
    expanded ||
    looking ||
    active === "favorites" ||
    results.findIndex((item) => modelKey(item) === modelKey(model)) >= 4
      ? results
      : results.slice(0, 4);

  useEffect(() => {
    if (managing) return;
    search.current?.focus();
    list.current
      ?.querySelector<HTMLElement>('[data-model][aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [managing]);

  function show(key: string) {
    setManaging(false);
    setFilter(key);
    setQuery("");
    setExpanded(false);
    setPending(null);
    search.current?.focus();
    list.current?.scrollTo(0, 0);
  }

  function toggle(key: string) {
    const next = new Set(favorites);
    if (!next.delete(key)) next.add(key);
    setFavorites(next);
    try {
      localStorage.setItem(favoriteKey, JSON.stringify([...next]));
    } catch {
      // Retain the in-memory choice when local storage is unavailable.
    }
  }

  function choose(item: ChatModel, dismiss = false) {
    if (permissions.disabled) return;
    if (
      sourceKey(item) !== sourceKey(model) &&
      (needsHistoryConsent(item) || permissions.access !== "readOnly")
    ) {
      setPending(item);
      return;
    }
    setPending(null);
    if (modelKey(item) !== modelKey(model)) onChange(selectModel(item));
    if (dismiss || sourceKey(item) !== sourceKey(model)) close();
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // macOS accessibility can keep keyboard focus in search while the menu is open.
      if (accessOpen) setAccessOpen(false);
      else if (pending) setPending(null);
      else close();
      return;
    }
    if (accessOpen || pending) return;
    if ((event.metaKey || event.ctrlKey) && /^[1-9]$/.test(event.key)) {
      event.preventDefault();
      const item = visible[Number(event.key) - 1];
      if (item) choose(item, true);
      return;
    }
    const buttons = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>("[data-model]") ?? [],
    );
    const index = buttons.findIndex((button) => button === event.target);
    if (event.target !== search.current && index < 0) return;
    if (event.key === "Enter") {
      event.preventDefault();
      const item = visible[Math.max(0, index)];
      if (item) choose(item, true);
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        event.key === "ArrowDown" ? index + 1 : index < 0 ? buttons.length - 1 : index - 1;
      (buttons[next] ?? search.current)?.focus();
    }
  }

  const rail =
    "relative grid size-9 shrink-0 place-items-center rounded-md text-secondary hover:bg-hover hover:text-ink aria-pressed:bg-hover aria-pressed:text-ink aria-pressed:after:absolute aria-pressed:after:right-0 aria-pressed:after:h-5 aria-pressed:after:w-0.75 aria-pressed:after:rounded-full aria-pressed:after:bg-blue-600";

  if (managing)
    return (
      <ModelSources
        groups={sources}
        current={sourceKey(model)}
        refreshing={refreshing}
        refreshModels={refreshModels}
        browse={show}
        back={() => setManaging(false)}
      />
    );

  const duplicates = new Set<string>();
  const names = new Set<string>();
  for (const item of results) {
    const label = name(item);
    if (names.has(label)) duplicates.add(label);
    names.add(label);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={keys}>
      <div className="grid min-h-0 flex-1 grid-cols-[2.75rem_minmax(0,1.66fr)_minmax(0,1fr)] max-[520px]:grid-cols-[2.5rem_minmax(0,1.5fr)_minmax(0,1fr)]">
        <div
          className="flex min-h-0 flex-col items-center gap-1 border-r border-line py-1"
          role="group"
          aria-label={t("models.providers")}
        >
          <button
            type="button"
            className={rail}
            title={t("models.favorites")}
            aria-label={t("models.favorites")}
            aria-pressed={active === "favorites"}
            onClick={() => show("favorites")}
          >
            <Star size={19} className="fill-current" />
          </button>
          <div className="mb-0.5 h-px w-8 shrink-0 bg-line" />
          <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto [scrollbar-width:thin]">
            {Array.from(sources, ([key, { model: item, label }]) => (
              <button
                type="button"
                key={key}
                className={rail}
                aria-label={label}
                title={label}
                aria-pressed={active === key}
                onClick={() => show(key)}
              >
                <ModelIcon model={item} size={20} />
              </button>
            ))}
          </div>
          <button
            type="button"
            className={rail}
            aria-label={t("models.manage")}
            title={t("models.manage")}
            onClick={() => {
              setPending(null);
              setManaging(true);
            }}
          >
            <Plus size={19} />
          </button>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col border-r border-line">
          <label className="mx-3 flex h-10.5 shrink-0 items-center gap-1.5 border-b border-line text-secondary focus-within:border-blue-600 narrow:mx-1.5">
            <Search size={16} className="shrink-0 opacity-65" />
            <input
              ref={search}
              type="text"
              aria-label={t("models.search")}
              placeholder={t("models.search")}
              className="min-w-0 flex-1 bg-transparent text-ink caret-blue-600 outline-none placeholder:text-secondary"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPending(null);
                list.current?.scrollTo(0, 0);
              }}
            />
          </label>
          <div
            ref={list}
            className="min-h-0 flex-1 space-y-0.5 overflow-x-hidden overflow-y-auto overscroll-contain px-3 py-2 [scrollbar-width:thin] max-[520px]:px-1.5"
          >
            {visible.map((item, index) => {
              const key = modelKey(item);
              const selected = modelKey(model) === key;
              const starred = favorites.has(key);
              const provider = duplicates.has(name(item)) ? source(item) : null;
              const label = provider ? name(item) + " · " + provider : name(item);
              return (
                <div
                  key={key}
                  className={`group flex ${provider ? "h-11" : "h-8"} min-w-0 items-center rounded-md pr-2 hover:bg-ink/7 focus-within:bg-ink/7 narrow:pr-0.5 ${selected ? "bg-ink/8" : ""}`}
                >
                  <button
                    type="button"
                    data-model=""
                    className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 narrow:gap-1 narrow:px-1"
                    title={label}
                    aria-label={label}
                    aria-pressed={selected}
                    onClick={() => choose(item)}
                  >
                    <span className="shrink-0 text-secondary max-[390px]:hidden">
                      <ModelIcon model={item} />
                    </span>
                    <span className="min-w-0 text-left max-[390px]:text-xs">
                      <span className="block truncate">{name(item)}</span>
                      {provider && (
                        <span className="block truncate text-[11px] text-secondary">
                          {provider}
                        </span>
                      )}
                    </span>
                    {selected && <Check className="shrink-0 text-secondary" size={14} />}
                  </button>
                  <button
                    type="button"
                    className="grid size-7 shrink-0 place-items-center rounded-md text-secondary opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-amber-500 aria-pressed:text-amber-500 aria-pressed:opacity-100 pointer-coarse:opacity-100"
                    aria-label={t(starred ? "models.remove" : "models.save", { name: label })}
                    aria-pressed={starred}
                    onClick={() => toggle(key)}
                  >
                    <Star size={13} fill={starred ? "currentColor" : "none"} />
                  </button>
                  {index < 9 && (
                    <kbd
                      aria-hidden="true"
                      className="rounded bg-ink/6 px-1 font-sans text-xs/5 font-medium text-secondary max-[520px]:hidden"
                    >
                      {modifier}
                      {index + 1}
                    </kbd>
                  )}
                </div>
              );
            })}
            {!visible.length && (
              <p className="p-2 text-[13px] text-secondary">
                {t(!looking && active === "favorites" ? "models.noFavorites" : "models.empty")}
              </p>
            )}
            {visible.length < results.length && (
              <button
                type="button"
                className="tool w-full pl-8 text-sm font-normal"
                onClick={() => setExpanded(true)}
              >
                {t("models.more")}
              </button>
            )}
          </div>
        </div>
        <section
          className="flex min-h-0 flex-col px-2 max-[520px]:px-1"
          aria-label={t("models.reasoning")}
        >
          <div className="mx-1 flex h-10.5 shrink-0 items-center justify-between gap-2 border-b border-line text-secondary">
            <span className="shrink-0">{t("models.reasoning")}</span>
            <span className="truncate text-xs max-[540px]:hidden">{shortName(name(model))}</span>
          </div>
          <div className="min-h-0 flex-1 space-y-0.5 overflow-x-hidden overflow-y-auto overscroll-contain py-2 [scrollbar-width:thin]">
            {model.levels.map((level) => (
              <button
                key={level}
                type="button"
                disabled={permissions.disabled}
                aria-pressed={effort === level}
                className="flex h-8 w-full items-center gap-1 rounded-md px-2 text-left hover:bg-hover narrow:px-1 [@media(height<=620px)]:h-7.5"
                onClick={() => {
                  setPending(null);
                  onChange({ ...selection, effort: level });
                }}
              >
                <span className="min-w-0 flex-1 truncate">{effortNames[level]}</span>
                {level === model.defaultEffort && (
                  <span className="text-xs text-secondary narrow:hidden">
                    {t("models.default")}
                  </span>
                )}
                {effort === level && <Check size={14} className="shrink-0" />}
              </button>
            ))}
            {!model.levels.length && (
              <p className="p-2 text-[13px] text-secondary">{t("models.automatic")}</p>
            )}
          </div>
        </section>
      </div>
      {pending ? (
        <div className="flex flex-wrap items-center justify-end gap-1 border-t border-line px-3 py-2 text-xs">
          <span className="min-w-36 flex-1 wrap-anywhere" role="status">
            {needsHistoryConsent(pending) && t("models.switchHint", { name: source(pending) })}
            {permissions.access !== "readOnly" &&
              " " + t("models.revokeAccess", { name: name(pending) })}
          </span>
          <button type="button" className="tool text-xs" onClick={() => setPending(null)}>
            {t("models.cancel")}
          </button>
          <button
            type="button"
            className="rounded-md bg-ink px-2.5 py-1.5 font-medium text-surface"
            onClick={() => {
              onChange(selectModel(pending), needsHistoryConsent(pending));
              close();
            }}
          >
            {t("models.switch")}
          </button>
        </div>
      ) : (
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-t border-line px-3 narrow:px-1.5">
          {model.supportsFast ? (
            <div
              role="group"
              aria-label={t("models.speed")}
              className="flex items-center rounded-lg bg-ink/6 p-0.5 text-xs font-medium text-secondary"
            >
              {[false, true].map((value) => (
                <button
                  type="button"
                  key={String(value)}
                  disabled={permissions.disabled}
                  aria-pressed={fast === value}
                  title={value ? t("models.fastHint") : undefined}
                  className="flex h-6 items-center gap-0.5 rounded-md px-2 hover:text-ink aria-pressed:bg-ink/9 aria-pressed:text-ink"
                  onClick={() => onChange({ ...selection, fast: value })}
                >
                  {value && <Zap className="fill-current" size={13} />}
                  {t(value ? "models.fast" : "models.standard")}
                </button>
              ))}
            </div>
          ) : (
            <span className="truncate text-xs text-secondary">{source(model)}</span>
          )}
          <Permissions
            selection={selection}
            permissions={{
              ...permissions,
              menu: { open: accessOpen, onOpenChange: setAccessOpen },
              onChange: (next) => {
                close();
                permissions.onChange(next);
              },
              onChooseFolder: () => {
                close();
                permissions.onChooseFolder();
              },
            }}
          />
        </div>
      )}
    </div>
  );
}
