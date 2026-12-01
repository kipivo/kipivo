import { useId, type ReactNode } from "react";

export function SettingsField({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5 text-sm">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}
