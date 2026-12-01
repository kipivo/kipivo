import { useId } from "react";
import { Notice } from "./notice";
import { Select } from "./select";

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
    <footer className="mx-auto flex max-w-7xl items-center justify-end gap-2 px-6 py-3">
      <label htmlFor={selectId} className="text-sm text-muted-foreground">
        {label}
      </label>
      <Select
        id={selectId}
        size="sm"
        className="w-auto"
        items={options}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
      />
    </footer>
  );
}
