import { defineConfig } from "vite";

// The native launcher writes one self-contained script to a temporary directory.
export default defineConfig({
  envDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: "src/runner.ts",
    target: "node22",
    minify: true,
    rolldownOptions: {
      output: {
        entryFileNames: "agent.mjs",
        codeSplitting: false,
      },
    },
  },
});
