import { cn, useTheme } from "@voidmix/ui";
import { useId } from "react";

export { MotionRoot, ThemeProvider, VoidmixProvider, cn, useTheme } from "@voidmix/ui";
export {
  Avatar,
  AvatarGroup,
  type AvatarGroupProps,
  type AvatarProps,
} from "@voidmix/ui/components/avatar";
export { Badge, type BadgeProps, type BadgeTone } from "@voidmix/ui/components/badge";
export { Button, type ButtonProps } from "@voidmix/ui/components/button";
export {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  type CardContentProps,
  type CardFooterProps,
  type CardHeaderProps,
  type CardProps,
} from "@voidmix/ui/components/card";
export { Dialog } from "@voidmix/ui/components/dialog";
export { Drawer, type DrawerProps, type DrawerSide } from "@voidmix/ui/components/drawer";
export { DropdownMenu } from "@voidmix/ui/components/dropdown-menu";
export { EmptyState, type EmptyStateProps } from "@voidmix/ui/components/empty-state";
export { IconButton, type IconButtonProps } from "@voidmix/ui/components/icon-button";
export { Kbd, type KbdProps } from "@voidmix/ui/components/kbd";
export { Popover } from "@voidmix/ui/components/popover";
export {
  SegmentedControl,
  type SegmentedControlProps,
  type SegmentOption,
} from "@voidmix/ui/components/segmented-control";
export { Select, type SelectOption, type SelectProps } from "@voidmix/ui/components/select";
export { Separator, type SeparatorProps } from "@voidmix/ui/components/separator";
export {
  Loading,
  Skeleton,
  type LoadingProps,
  type SkeletonProps,
} from "@voidmix/ui/components/skeleton";
export { Spinner, type SpinnerProps } from "@voidmix/ui/components/spinner";
export { Switch, type SwitchProps } from "@voidmix/ui/components/switch";
export { TextArea, type TextAreaProps } from "@voidmix/ui/components/text-area";
export { TextField, type TextFieldProps } from "@voidmix/ui/components/text-field";
export { Tooltip, type TooltipProps } from "@voidmix/ui/components/tooltip";
export { Slider } from "@voidmix/ui/controls";
export { SecretField, type SecretFieldProps } from "@voidmix/ui/components/secret-field";
export {
  LoadingForm,
  LoadingRows,
  LoadingSpinnerRow,
  type LoadingFormProps,
  type LoadingRowsProps,
  type LoadingSpinnerRowProps,
} from "./loading-state.js";
export {
  SettingsGroup,
  SettingsItemRow,
  SettingsModal,
  ThemeThumb,
  filterSettingsNavItems,
  type SettingsModalProps,
  type SettingsNavItem,
} from "./settings-modal.js";
export { StatusBanner, type StatusBannerProps, type StatusBannerTone } from "./status-banner.js";

export function KipivoIcon({ size = 96, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
      className={cn("select-none", className)}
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
    path: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0",
  },
  {
    value: "system",
    path: "M5 4h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM12 17v3m-4 0h8",
  },
  { value: "dark", path: "M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" },
] as const;

type Choice = { value: string; label: string; lang?: string; iconPath?: string };
interface PickerProps {
  label: string;
  value: string;
  options: readonly Choice[];
  onChange(value: string): void;
  disabled?: boolean;
}

interface PreferencesProps {
  layout?: "inline" | "rows";
  onThemeChange?: (value: string) => void;
  language: PickerProps;
  theme: Record<(typeof themes)[number]["value"] | "appearance", string>;
  disabled?: boolean;
}

function Picker({ label, value, options, onChange, disabled }: PickerProps) {
  const name = useId();
  return (
    <fieldset
      className="inline-flex gap-0.5 rounded-full border border-line bg-hover p-[3px]"
      aria-label={label}
      disabled={disabled}
    >
      {options.map((option) => (
        <label
          key={option.value}
          title={option.label}
          lang={option.lang}
          className={cn(
            "relative grid h-7 place-items-center rounded-full text-secondary hover:text-ink has-checked:bg-surface has-checked:text-ink has-checked:shadow-picker has-focus-visible:shadow-[inset_0_0_0_1.5px_var(--color-border)] pointer-coarse:h-10",
            option.iconPath
              ? "w-8 pointer-coarse:w-10"
              : "px-2.5 text-[13px] font-medium whitespace-nowrap max-[360px]:px-1.5",
          )}
        >
          <input
            className="absolute inset-0 size-full cursor-pointer opacity-0"
            type="radio"
            name={name}
            value={option.value}
            aria-label={option.label}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          {option.iconPath ? (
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
              <path d={option.iconPath} />
            </svg>
          ) : (
            option.label
          )}
        </label>
      ))}
    </fieldset>
  );
}

export function Preferences({
  language,
  theme,
  disabled = false,
  layout = "inline",
  onThemeChange,
}: PreferencesProps) {
  const { theme: selected = "system", setTheme } = useTheme();
  const languages = <Picker {...language} disabled={disabled} />;
  const appearance = (
    <Picker
      disabled={disabled}
      label={theme.appearance}
      value={selected}
      onChange={(value) => {
        setTheme(value);
        onThemeChange?.(value);
      }}
      options={themes.map(({ value, path }) => ({ value, label: theme[value], iconPath: path }))}
    />
  );
  if (layout === "rows") {
    return (
      <div className="divide-y divide-line">
        <div className="flex flex-wrap items-center justify-between gap-2 py-3">
          <span>{language.label}</span>
          {languages}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 py-3">
          <span>{theme.appearance}</span>
          {appearance}
        </div>
      </div>
    );
  }
  return (
    <div className="inline-flex items-center gap-2">
      {languages}
      {appearance}
    </div>
  );
}
