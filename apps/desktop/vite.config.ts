import { paraglide } from "@kipivo/i18n/vite";
import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    paraglide(),
    tailwind(),
    tanstackStart({ spa: { enabled: true, prerender: { outputPath: "/index.html" } } }),
    react(),
  ],
  server: { host: "127.0.0.1", port: 1420, strictPort: true },
  clearScreen: false,
});
