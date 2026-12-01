import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [{ title: "Kipivo Docs" }, { httpEquiv: "refresh", content: "0;url=/en" }],
  }),
  component: DocsRootRedirect,
});

function DocsRootRedirect() {
  const navigate = useNavigate();

  useEffect(() => {
    const preferred = navigator.language?.toLowerCase().startsWith("zh") ? "zh" : "en";
    void navigate({ to: "/$lang/$", params: { lang: preferred, _splat: "" }, replace: true });
  }, [navigate]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">Kipivo Docs</h1>
      <p className="text-sm text-fd-muted-foreground">
        Redirecting to documentation… Choose a language below if you are not redirected.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link
          to="/$lang/$"
          params={{ lang: "en", _splat: "" }}
          className="rounded-lg bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground"
        >
          English
        </Link>
        <Link
          to="/$lang/$"
          params={{ lang: "zh", _splat: "" }}
          className="rounded-lg border border-fd-border bg-fd-card px-4 py-2 text-sm font-medium text-fd-foreground"
        >
          简体中文
        </Link>
      </div>
    </main>
  );
}
