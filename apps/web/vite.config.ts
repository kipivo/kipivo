import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwind(), tanstackStart(), react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: Object.fromEntries(
      ["/api", "/rpc", "/sse", "/device", "/ws/runner"].map((path) => [
        path,
        {
          target: process.env.KIPIVO_WEB_API_TARGET ?? "http://127.0.0.1:3000",
          ws: path === "/ws/runner",
        },
      ]),
    ),
  },
});
