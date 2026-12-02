import { createHash } from "node:crypto";
import { basename } from "node:path";
import { paraglide } from "@kipivo/i18n/vite";
import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, type Plugin } from "vite";
import { readWebApiTarget } from "./src/env";

const noStore = { headers: { "cache-control": "no-store" } };

const privateDocument = { headers: { ...noStore.headers, "referrer-policy": "no-referrer" } };

const publicCache = {
  headers: { "cache-control": "public, max-age=300, stale-while-revalidate=86400" },
};

const movedServerFnModules = new Set([
  "src/features/auth/workspace-invitation.ts",
  "src/features/console/session-preflight.ts",
  "src/features/marketing/public-seo.ts",
  "src/features/ops/ops-access.ts",
]);

export default defineConfig(({ command }) => ({
  plugins: [
    paraglide(),
    tailwind(),
    tanstackStart({
      serverFns: {
        generateFunctionId({ filename, functionName }) {
          // Keep the production URLs generated before these server functions moved.
          if (movedServerFnModules.has(filename))
            return createHash("sha256")
              .update(`src/${basename(filename)}--${functionName}`)
              .digest("hex");
        },
      },
    }),
    // Keep Vite in charge of proxying to the control plane during development.
    command === "build" &&
      nitro({
        preset: "bun",
        serverEntry: "./src/nitro-server.ts",
        plugins: ["./src/nitro-telemetry.ts"],
        handlers: [{ route: "/healthz", method: "GET", handler: "./src/health.ts" }],
        routeRules: {
          "/assets/**": {
            headers: {
              "cache-control": "public, max-age=31536000, immutable",
              "x-content-type-options": "nosniff",
            },
          },
          "/dispatch": privateDocument,
          "/console/dispatch": privateDocument,
          "/sign-in": privateDocument,
          "/sign-up": privateDocument,
          "/forgot-password": privateDocument,
          "/reset-password": privateDocument,
          "/two-factor": privateDocument,
          "/desktop-sign-in": privateDocument,
          "/mobile-sign-in": privateDocument,
          "/oauth/consent": privateDocument,
          "/invitations/**": noStore,
          "/ops": noStore,
          "/ops/**": noStore,
          "/console": noStore,
          "/console/**": noStore,
          "/workspaces/**": noStore,
          "/": noStore,
          "/healthz": noStore,
          ...Object.fromEntries(
            ["en", "zh"].flatMap((locale) =>
              ["", "/privacy", "/terms"].map((suffix) => [`/${locale}${suffix}`, publicCache]),
            ),
          ),
          "/robots.txt": publicCache,
          "/sitemap.xml": publicCache,
        },
      }),
    react(),
    verifyPublicBundle(),
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: Object.fromEntries(
      [
        "/api",
        "/rpc",
        "/sse",
        "/device",
        "/ws/runner",
        "/healthz",
        "/readyz",
        "/webhooks",
        "/mcp",
        "/.well-known",
      ].map((path) => [
        path,
        {
          target: readWebApiTarget(process.env),
          ws: path === "/ws/runner",
        },
      ]),
    ),
  },
}));

const publicModule =
  /\/src\/(?:layouts\/(?:landing|auth-layout)\.tsx|features\/(?:auth\/[^?]+|marketing\/public-site\.tsx)|routes\/(?:invitations\.\$token\.tsx|dispatch\.tsx|__root\.tsx|index\.tsx|\(auth\)\/[^?]+|\(console\)\/console\/(?:index|route)\.tsx|\((?:marketing|docs)\)\/[^?]+))(?:\?|$)/;
const consoleModule = /\/packages\/(?:client|blocks)\/src\//;
const routeSchemas = /\/packages\/blocks\/src\/console-paths\.ts$/;

function verifyPublicBundle(): Plugin {
  return {
    name: "kipivo-verify-public-bundle",
    apply: "build",
    generateBundle(_, bundle) {
      if (this.environment.name !== "client") return;
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        if (
          output.moduleIds.some((id) =>
            /\/packages\/env\/src\/|\/src\/env(?:\.server)?\.ts(?:\?|$)/.test(id),
          )
        )
          this.error("Server environment configuration reached a browser bundle");
      }
      const shells = Object.values(bundle).filter(
        (chunk) =>
          chunk.type === "chunk" &&
          (chunk.isEntry || chunk.moduleIds.some((id) => publicModule.test(id))),
      );
      if (!shells.some((chunk) => chunk.type === "chunk" && chunk.isEntry)) {
        this.error("Missing public client entry chunk");
      }
      const pending = shells.map(({ fileName }) => fileName);
      const checked = new Set<string>();
      while (pending.length) {
        const file = pending.pop()!;
        if (checked.has(file)) continue;
        checked.add(file);
        const chunk = bundle[file];
        if (chunk?.type !== "chunk") continue;
        for (const id of chunk.moduleIds) {
          if (
            (consoleModule.test(id) ||
              /\/(?:motion|framer-motion|motion-dom|motion-utils)\//.test(id)) &&
            !routeSchemas.test(id) &&
            chunk.modules[id]?.renderedLength !== 0
          ) {
            this.error(`Public bundle ${file} includes ${id}`);
          }
        }
        pending.push(...chunk.imports);
      }
    },
  };
}
