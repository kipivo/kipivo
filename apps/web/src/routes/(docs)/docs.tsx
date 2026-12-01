import { createFileRoute, redirect } from "@tanstack/react-router";
import { requestLocale } from "../../locale";

export const Route = createFileRoute("/(docs)/docs")({
  beforeLoad: async () => {
    const locale = await requestLocale();
    throw redirect({ href: `/${locale}/docs`, headers: { "Cache-Control": "no-store" } });
  },
});
