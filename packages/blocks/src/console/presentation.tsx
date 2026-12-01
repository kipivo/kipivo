import { useLocale } from "@kipivo/i18n";
import { publicNotFound } from "@kipivo/i18n/messages";
import type { ReactNode } from "react";
import { Notice } from "../notice";

export const row =
  "block rounded-control border border-border bg-card px-4 py-3 hover:border-primary focus-visible:outline-2 focus-visible:outline-primary";
export function Title({ children }: { children: ReactNode }) {
  return <h1 className="text-3xl font-semibold tracking-tight">{children}</h1>;
}

export function ConsoleNotFound() {
  const locale = useLocale();
  return <Notice>{publicNotFound({}, { locale })}</Notice>;
}
