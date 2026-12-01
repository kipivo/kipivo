import { readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import mdx from "fumadocs-mdx/vite";
import { defineConfig } from "vite";
import * as sourceConfig from "./source.config.ts";

const appDir = dirname(fileURLToPath(import.meta.url));
const contentDir = join(appDir, "content");

function collectDocPaths(dir: string, root = dir): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      paths.push(...collectDocPaths(full, root));
      continue;
    }
    if (!/\.(?:mdx|md)$/.test(entry.name)) continue;
    const rel = relative(root, full)
      .replaceAll("\\", "/")
      .replace(/\.(?:mdx|md)$/, "");
    const routePath = rel.endsWith("/index") ? `/${rel.slice(0, -"/index".length)}` : `/${rel}`;
    paths.push(routePath);
  }
  return paths.sort();
}

const prerenderPages = [
  { path: "/" },
  ...collectDocPaths(contentDir).map((path) => ({ path })),
  { path: "/search.json", prerender: { autoSubfolderIndex: false } },
  { path: "/sitemap.xml", prerender: { autoSubfolderIndex: false } },
  { path: "/robots.txt", prerender: { autoSubfolderIndex: false } },
];

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(appDir, "src"),
      collections: resolve(appDir, ".source"),
    },
  },
  plugins: [
    mdx(sourceConfig),
    tailwind(),
    tanstackStart({
      pages: prerenderPages,
      prerender: {
        enabled: true,
        crawlLinks: true,
        autoStaticPathsDiscovery: true,
        failOnError: true,
      },
    }),
    react(),
  ],
  server: {
    host: "127.0.0.1",
    port: 4321,
    strictPort: true,
  },
});
