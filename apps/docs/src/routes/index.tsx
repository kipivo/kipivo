import { Button } from "@base-ui/react/button";
import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Kipivo Docs" },
      {
        name: "description",
        content: "Install Kipivo, connect a model, review file changes and run local services.",
      },
    ],
  }),
  component: Home,
});

function Home() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col justify-center gap-8 px-6 py-20">
      <p className="text-sm font-semibold uppercase tracking-[0.22em] text-fd-muted-foreground">
        Kipivo
      </p>
      <h1 className="max-w-3xl text-5xl font-semibold tracking-tight text-fd-foreground">
        Use Kipivo on desktop or in a terminal
      </h1>
      <p className="max-w-2xl text-lg leading-8 text-fd-muted-foreground">
        Connect a model, ask about a project and review changes. Find setup instructions for
        background tasks, web search and self-hosted services.
      </p>
      <div className="flex flex-wrap items-center gap-5">
        <Button
          nativeButton={false}
          render={<Link to="/docs" />}
          className="inline-flex w-fit items-center rounded-full bg-fd-primary px-5 py-3 text-sm font-medium text-fd-primary-foreground shadow-sm transition-opacity hover:opacity-90"
        >
          Open documentation
        </Button>
        <Link
          to="/docs/$"
          params={{ _splat: "changelog" }}
          className="text-sm font-medium text-fd-foreground underline-offset-4 hover:underline"
        >
          Changelog
        </Link>
      </div>
    </main>
  );
}
