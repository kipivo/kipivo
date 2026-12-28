import { defineConfig } from "vite";

export default defineConfig({
  root: ".",
  envDir: false,
  base: "./",
  build: {
    target: "safari17",
    outDir: "embed/app",
    emptyOutDir: true,
    // The favicon and the workbench share a single emitted logo.
    assetsInlineLimit: (file) => (/[\\/]kipivo\.svg$/.test(file) ? false : undefined),
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
            },
            {
              name: "markdown-vendor",
              test: /[\\/]node_modules[\\/](?:react-markdown|remark-|rehype-|unified|micromark|mdast-|hast-|unist-|vfile|devlop|property-information|html-url-attributes|estree-)/,
            },
          ],
        },
      },
      onLog(level, log, handler) {
        // This app only builds client code. Libraries like lucide-react and TanStack mark modules for RSC consumers.
        if (log.code === "MODULE_LEVEL_DIRECTIVE" && log.message.includes("use client")) return;
        handler(level, log);
      },
    },
  },
});
