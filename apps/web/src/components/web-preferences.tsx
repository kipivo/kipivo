import { DropdownMenu, MotionRoot, useTheme } from "@kipivo/ui";
import { useId } from "react";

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

type Choice = { value: string; label: string; lang?: string };

interface WebPreferencesProps {
  language: {
    label: string;
    value: string;
    options: readonly Choice[];
    onChange(value: string): void;
  };
  theme: Record<(typeof themes)[number]["value"] | "appearance", string>;
  disabled?: boolean;
}

export function WebPreferences({ language, theme, disabled = false }: WebPreferencesProps) {
  const { theme: selected = "system", setTheme } = useTheme();
  const themeGroupName = useId();

  return (
    <div className="inline-flex items-center gap-2">
      <MotionRoot reducedMotion="user">
        <DropdownMenu
          side="bottom"
          align="end"
          width="10.5rem"
          aria-label={language.label}
          menuClassName="overflow-hidden! rounded-xl border border-line bg-surface p-1 text-ink shadow-[0_14px_38px_-14px_rgba(0,0,0,0.28)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_18px_46px_-14px_rgba(0,0,0,0.85)] [&_[data-slot=dropdown-menu-item][data-highlighted]]:bg-hover [&_span[data-unchecked]]:invisible"
          items={language.options.map((option) => ({
            label: option.label,
            type: "radio" as const,
            checked: option.value === language.value,
            disabled,
            onSelect: () => language.onChange(option.value),
          }))}
          trigger={({ open, triggerProps }) => (
            <button
              {...triggerProps}
              type="button"
              disabled={disabled}
              title={language.label}
              aria-label={language.label}
              className={`grid size-8.5 cursor-pointer place-items-center rounded-full border transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 ${
                open
                  ? "border-ink/25 bg-surface text-ink"
                  : "border-line bg-surface/80 text-secondary hover:border-ink/25 hover:bg-surface hover:text-ink"
              }`}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9.5" />
                <path d="M2.5 12h19M12 2.5a14.5 14.5 0 0 1 0 19M12 2.5a14.5 14.5 0 0 0 0 19" />
              </svg>
            </button>
          )}
        />
      </MotionRoot>

      <fieldset
        className="inline-flex gap-0.5 rounded-full border border-line bg-hover p-[3px]"
        aria-label={theme.appearance}
        disabled={disabled}
      >
        {themes.map(({ value, path }) => (
          <label
            key={value}
            title={theme[value]}
            className="relative grid h-7 w-8 place-items-center rounded-full text-secondary transition-colors hover:text-ink has-checked:bg-surface has-checked:text-ink has-checked:shadow-picker has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring pointer-coarse:h-10 pointer-coarse:w-10"
          >
            <input
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              type="radio"
              name={themeGroupName}
              value={value}
              aria-label={theme[value]}
              checked={selected === value}
              onChange={() => setTheme(value)}
            />
            <svg
              width="16"
              height="16"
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
    </div>
  );
}
