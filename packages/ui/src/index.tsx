import { useEffect, useState } from "react";
import icon from "./kipivo.png";

export function KipivoIcon({ size = 96 }: { size?: number }) {
  return <img src={icon} width={size} height={size} alt="" draggable={false} />;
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

type Theme = (typeof themes)[number]["value"];

export function ThemePicker() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const stored = localStorage.getItem("kipivo.theme");
      return themes.find((item) => item.value === stored)?.value ?? "system";
    } catch {
      return "system";
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  function select(value: Theme) {
    setTheme(value);
    try {
      localStorage.setItem("kipivo.theme", value);
    } catch {
      // The selection still applies for this window.
    }
  }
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
            checked={theme === value}
            onChange={() => select(value)}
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
