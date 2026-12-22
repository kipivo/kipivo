import { defineConfig } from "vite";

export default defineConfig({
  envDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: "src/index.ts",
    target: "node24",
    minify: true,
    rolldownOptions: { output: { entryFileNames: "index.mjs", codeSplitting: false } },
  },
});
