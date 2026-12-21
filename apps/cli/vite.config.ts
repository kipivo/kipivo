import { defineConfig } from "vite";

// Ship one Node entry so a machine without the workspace can run the CLI.
export default defineConfig({
  envDir: false,
  define: { __KIPIVO_CLI_RELEASE__: true },
  ssr: { noExternal: true },
  build: {
    ssr: "src/index.ts",
    target: "node24",
    license: { fileName: "THIRD_PARTY_NOTICES.md" },
    minify: true,
    rolldownOptions: { output: { entryFileNames: "kipivo.mjs", codeSplitting: false } },
  },
});
