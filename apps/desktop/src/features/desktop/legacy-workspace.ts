import { redirect } from "@tanstack/react-router";

export function redirectWorkspace({ location }: { location: { href: string } }): never {
  throw redirect({
    href: `/console${location.href}`,
    replace: true,
    statusCode: 308,
    headers: { "cache-control": "no-store" },
  });
}
