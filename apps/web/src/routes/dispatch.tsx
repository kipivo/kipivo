import { promptLink } from "@kipivo/protocol";
import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dispatch")({
  beforeLoad: ({ location }) => {
    const params = new URLSearchParams(location.searchStr);
    const entries = [...params.entries()];
    const link =
      params.size === new Set(params.keys()).size
        ? promptLink.safeParse(Object.fromEntries(entries))
        : undefined;
    throw redirect({ to: "/console/dispatch", search: link?.data ?? {}, replace: true });
  },
});
