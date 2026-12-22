import { defineConfig } from "vite";

export default defineConfig({
  envDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: "src/desktop.ts",
    target: "node24",
    minify: true,
    rolldownOptions: { output: { entryFileNames: "service.mjs", codeSplitting: false } },
  },
});
