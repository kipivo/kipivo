import { voidmix } from "@kipivo/ui/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command, mode }) => ({
  publicDir: "../../assets/brand/web",
  plugins: [voidmix(), tailwindcss(), react()],
  define: { __KIPIVO_DESKTOP_WEB__: command === "serve" && mode === "desktop-web" },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
