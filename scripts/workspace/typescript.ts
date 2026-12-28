import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

const root = new URL("../../", import.meta.url).href;

function isSource(url: string | undefined) {
  return (
    url?.startsWith(root) &&
    /^(?:scripts|(?:apps|packages)\/[^/]+\/(?:src|scripts))\//.test(url.slice(root.length)) &&
    !url.includes("/node_modules/")
  );
}

// Node strips types but resolves specifiers literally. Only map relative imports
// in workspace source, leaving real JavaScript, dependencies and builds alone.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const { parentURL } = context;
    if (!/^\.{1,2}\/.*\.js$/.test(specifier) || !isSource(parentURL)) {
      return nextResolve(specifier, context);
    }
    const file = new URL(specifier, parentURL);
    if (!isSource(file.href) || existsSync(file)) return nextResolve(specifier, context);
    file.pathname = file.pathname.slice(0, -3) + ".ts";
    return nextResolve(existsSync(file) ? file.href : specifier, context);
  },
});
