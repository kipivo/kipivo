import type { ReactNode } from "react";

export const row =
  "block rounded-control border border-line bg-panel px-4 py-3 hover:border-primary focus-visible:outline-2 focus-visible:outline-primary";
export function Title({ children }: { children: ReactNode }) {
  return <h1 className="text-3xl font-semibold tracking-tight">{children}</h1>;
}
