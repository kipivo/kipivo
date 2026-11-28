import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwind()],
  server: { host: "127.0.0.1", port: 1420, strictPort: true },
  clearScreen: false,
});
