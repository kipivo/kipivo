import { join } from "node:path";
import { voidmix } from "@kipivo/ui/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath, type Plugin } from "vite";

function watchAgent(): Plugin {
  return {
    name: "kipivo:watch-agent",
    apply: "serve",
    configureServer(server) {
      const runtime = process.env.KIPIVO_DEV_RUNTIME;
      if (!runtime) return;
      const agent = normalizePath(join(runtime, "agent.mjs"));
      server.watcher.add(agent);
      server.watcher.on("all", (event, path) => {
        if ((event === "change" || event === "add") && normalizePath(path) === agent)
          server.ws.send("kipivo:agent-updated");
      });
    },
  };
}

export default defineConfig(({ command, mode }) => ({
  publicDir: "../../assets/brand/web",
  plugins: [voidmix(), tailwindcss(), react(), watchAgent()],
  define: { __KIPIVO_DESKTOP_WEB__: command === "serve" && mode === "desktop-web" },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
