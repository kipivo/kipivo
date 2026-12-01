import type { PromptLink } from "@kipivo/protocol";

const promptLinkBudget = 8 * 1024;

export function directPromptLink(
  base: string,
  { project, text }: Pick<PromptLink, "project" | "text">,
) {
  const url = new URL(base);
  url.search = new URLSearchParams({ project, text }).toString();
  const direct = url.href;
  if (url.pathname === "/dispatch") url.pathname = "/console/dispatch";
  const encode = new TextEncoder();
  return Math.max(encode.encode(direct).length, encode.encode(url.href).length) <= promptLinkBudget
    ? direct
    : undefined;
}

export function shortPromptLink(base: string, ref: string) {
  const url = new URL("/dispatch", base);
  url.protocol = "https:";
  url.searchParams.set("ref", ref);
  return url.href;
}
