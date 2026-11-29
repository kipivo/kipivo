// The TanStack production SSR entry is emitted by Vite.
const serverEntry = "./dist/server/server.js";
const { default: entry } = (await import(serverEntry)) as {
  default: { fetch(request: Request): Promise<Response> };
};

const assetPath = /^\/assets\/([a-zA-Z0-9._()-]+)$/;
export function serveWeb(
  hostname = process.env.HOST ?? "0.0.0.0",
  port = Number(process.env.PORT ?? 3001),
) {
  return Bun.serve({
    hostname,
    port,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/healthz")
        return new Response("ok", { headers: { "Cache-Control": "no-store" } });
      const [, asset] = assetPath.exec(pathname) ?? [];
      if (asset && asset !== "." && asset !== ".." && ["GET", "HEAD"].includes(request.method)) {
        const file = Bun.file(new URL(`./dist/client/assets/${asset}`, import.meta.url));
        if (!(await file.exists())) return new Response(null, { status: 404 });
        return new Response(request.method === "HEAD" ? null : file, {
          headers: {
            "Content-Type": file.type,
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      return entry.fetch(request);
    },
  });
}

if (import.meta.main) serveWeb();
