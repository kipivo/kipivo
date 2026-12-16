import type { ReactNode } from "react";
export { cn } from "@voidmix/ui";
export { Dialog } from "@voidmix/ui/components/dialog";
export { Switch } from "@voidmix/ui/components/switch";

export const uiField =
  "min-w-0 rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink outline-none transition-colors focus:border-ink/40 disabled:opacity-60";

export const uiButton = {
  primary:
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-ink px-3.5 py-1.5 text-xs font-medium text-canvas transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50",
  secondary:
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50",
  danger:
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-accent/40 bg-surface px-3 py-1.5 text-xs font-medium text-accent transition-colors hover:bg-accent/10 disabled:cursor-not-allowed disabled:opacity-50",
} as const;

export function SettingsSection({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-secondary">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function SettingsCard({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={
        className
          ? `divide-y divide-line rounded-xl border border-line bg-surface ${className}`
          : "divide-y divide-line rounded-xl border border-line bg-surface"
      }
    >
      {children}
    </div>
  );
}

export function KipivoIcon({ size = 96, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
      className={className ? `select-none ${className}` : "select-none"}
    >
      <path
        className="fill-ink"
        d="M 17.46 14.69 L 48.39 42.34 C 47.31 43.61 43.48 47.87 41.91 49.95 C 40.34 52.04 40.74 49.78 38.95 54.84 C 37.17 59.90 32.50 76.07 31.21 80.32 L 20.86 84.42 L 32.24 48.58 C 30.47 47.01 23.93 41.40 21.66 39.15 C 19.39 36.90 19.29 36.44 18.59 35.05 C 17.89 33.67 17.65 34.24 17.46 30.84 C 17.27 27.45 17.46 17.38 17.46 14.69 Z"
      />
      <path
        className="fill-ink"
        d="M 84.53 20.51 L 67.59 30.86 L 61.90 40.64 L 55.41 40.64 L 64.17 29.73 L 48.21 35.92 L 45.93 34.18 C 47.07 33.74 49.55 29.25 50.86 27.68 C 52.17 26.11 52.59 26.20 54.16 25.52 C 55.73 24.84 59.28 23.90 60.31 23.58 C 61.58 23.85 63.89 25.69 67.93 25.18 C 71.96 24.66 81.77 21.29 84.53 20.51 Z"
      />
      <path
        className="fill-brand"
        d="M 55.19 40.64 L 61.79 40.64 C 61.63 42.01 61.33 46.26 60.87 48.26 C 60.42 50.27 59.99 51.30 59.06 52.81 C 58.13 54.33 58.55 54.70 55.31 57.36 C 52.07 60.02 42.22 66.84 39.60 68.74 C 40.32 66.40 42.82 57.66 43.93 54.74 C 45.02 51.82 44.33 53.57 46.21 51.22 C 48.09 48.87 53.70 42.40 55.19 40.64 Z"
      />
      <path
        className="fill-brand"
        d="M 59.20 60.51 L 78.64 84.92 L 61.70 84.92 L 48.39 68.81 L 59.20 60.51 Z"
      />
    </svg>
  );
}

const themes = [
  {
    value: "light",
    label: "浅色",
    path: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0",
  },
  {
    value: "system",
    label: "跟随系统",
    path: "M5 4h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM12 17v3m-4 0h8",
  },
  { value: "dark", label: "深色", path: "M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" },
] as const;

export type Theme = (typeof themes)[number]["value"];

export function resolveTheme(value: unknown): Theme {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

export function ThemePicker({
  value: selected,
  onChange,
}: {
  value: Theme;
  onChange: (theme: Theme) => void;
}) {
  return (
    <fieldset
      className="mx-0.5 inline-flex gap-0.5 rounded-full border border-line bg-hover p-[3px]"
      aria-label="外观"
    >
      {themes.map(({ value, label, path }) => (
        <label
          key={value}
          title={label}
          className="relative grid h-7 w-8 place-items-center rounded-full text-secondary hover:text-ink has-checked:bg-surface has-checked:text-ink has-checked:shadow-picker has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
        >
          <input
            className="absolute inset-0 size-full cursor-pointer opacity-0"
            type="radio"
            name="appearance"
            aria-label={label}
            checked={selected === value}
            onChange={() => onChange(value)}
          />
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d={path} />
          </svg>
        </label>
      ))}
    </fieldset>
  );
}
