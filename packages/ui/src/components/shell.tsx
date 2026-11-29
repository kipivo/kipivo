import { useId } from "react";
import { Notice } from "./notice";

export function SkipLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      className="sr-only focus:not-sr-only focus:absolute focus:z-30 focus:bg-panel focus:p-3"
    >
      {label}
    </a>
  );
}

export function NotFoundNotice({ message }: { message: string }) {
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
      <Notice>{message}</Notice>
    </main>
  );
}

export function LanguageFooter({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string; lang?: string }[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const selectId = useId();
  return (
    <footer className="mx-auto flex max-w-7xl justify-end px-6 py-3">
      <label htmlFor={selectId} className="flex items-center gap-2 text-sm text-muted-foreground">
        {label}
        <select
          id={selectId}
          className="rounded-control border border-line bg-panel px-2 py-1 text-foreground"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value} lang={option.lang}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    </footer>
  );
}
