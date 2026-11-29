import { defineConfig } from "@inlang/paraglide-js";

export default defineConfig({
  // Hosts own language detection and persistence, including inside a WebView.
  isServer: "true",
  strategy: ["globalVariable", "baseLocale"],
  emitTsDeclarations: true,
  outputStructure: "message-modules",
});
