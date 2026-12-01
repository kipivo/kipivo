import { Link } from "@tanstack/react-router";

export function DocsNotFound() {
  return (
    <main className="mx-auto flex min-h-[70dvh] max-w-xl flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="font-mono text-sm text-fd-muted-foreground">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-sm text-fd-muted-foreground">
        The documentation page you requested does not exist.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
        <Link
          to="/$lang/$"
          params={{ lang: "en", _splat: "" }}
          className="rounded-lg bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground"
        >
          English Docs
        </Link>
        <Link
          to="/$lang/$"
          params={{ lang: "zh", _splat: "" }}
          className="rounded-lg border border-fd-border bg-fd-card px-4 py-2 text-sm font-medium text-fd-foreground"
        >
          简体中文文档
        </Link>
      </div>
    </main>
  );
}
