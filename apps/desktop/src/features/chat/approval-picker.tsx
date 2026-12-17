import { Globe } from "@kipivo/ui/icons";

type Scope = "" | "search" | "web";

export function ApprovalPicker({
  scope,
  autoSearch,
  autoFetch,
  supported,
  disabled,
  openWeb,
}: {
  scope: Scope;
  autoSearch: boolean;
  autoFetch: boolean;
  supported: boolean;
  disabled: boolean;
  openWeb: () => void;
}) {
  const automatic =
    autoSearch && autoFetch
      ? "自动联网"
      : autoSearch
        ? "自动搜索"
        : autoFetch
          ? "自动读网页"
          : "联网前询问";
  const label = !supported
    ? "联网设置"
    : scope === "web"
      ? "本轮联网"
      : scope === "search"
        ? "本轮搜索"
        : automatic;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={openWeb}
      title="联网设置"
      aria-label="联网设置"
      aria-haspopup="dialog"
      className="flex shrink-0 items-center gap-1 rounded-full bg-hover px-2 py-1 hover:text-ink disabled:opacity-60 data-[granted=true]:text-accent"
      data-granted={supported && (!!scope || autoSearch || autoFetch)}
    >
      <Globe size={14} />
      {label}
    </button>
  );
}
