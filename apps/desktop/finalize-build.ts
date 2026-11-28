import { join } from "node:path";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { verifyClientCss } from "../../scripts/verify-client-css";
import config from "./src-tauri/tauri.conf.json";

type Element = DefaultTreeAdapterTypes.Element;
function* elements(node: DefaultTreeAdapterTypes.Node): Generator<Element> {
  if ("tagName" in node) yield node;
  if ("childNodes" in node) {
    for (const child of node.childNodes) yield* elements(child);
  }
}

const dist = join(import.meta.dir, "src-tauri", config.build.frontendDist);
await verifyClientCss(dist);
const index = join(dist, "index.html");
let html = await Bun.file(index).text();
const patches: { start: number; end: number; replacement: string }[] = [];

// Keep Start's synchronous bootstrap and stream boundary in place, but serve
// their code from the app origin so Tauri can keep script-src 'self'.
for (const element of elements(parse(html, { sourceCodeLocationInfo: true }))) {
  if (element.tagName !== "script" || element.attrs.some(({ name }) => name === "src")) continue;
  const location = element.sourceCodeLocation;
  if (
    !location?.startTag ||
    !location.endTag ||
    element.attrs.some(({ name }) => name === "type")
  ) {
    throw new Error("Unexpected inline script in the Start SPA shell");
  }
  const start = location.startTag.endOffset - 1;
  const code = html.slice(start + 1, location.endTag.startOffset);
  const hash = new Bun.CryptoHasher("sha256").update(code).digest("hex").slice(0, 16);
  const src = `/assets/start-${hash}.js`;
  await Bun.write(join(dist, src), code);
  patches.push({ start, end: location.endTag.startOffset, replacement: ` src="${src}">` });
}

for (const { start, end, replacement } of patches.reverse()) {
  html = html.slice(0, start) + replacement + html.slice(end);
}

let moduleEntry = false;
let stylesheet = false;
for (const { tagName, attrs } of elements(parse(html))) {
  if (attrs.some(({ name }) => name.startsWith("on"))) {
    throw new Error("Unexpected inline event handler in the Start SPA shell");
  }
  const attributes = Object.fromEntries(attrs.map(({ name, value }) => [name, value]));
  const script = tagName === "script";
  const css = tagName === "link" && attributes.rel === "stylesheet";
  const preload = tagName === "link" && attributes.rel === "modulepreload";
  if (!script && !css && !preload) continue;

  const path = script ? attributes.src : attributes.href;
  if (
    !path ||
    !/^\/assets\/[\w.-]+\.(js|css)$/.test(path) ||
    !(await Bun.file(join(dist, path)).exists())
  ) {
    throw new Error(`Missing or non-local resource in the Start SPA shell: ${path}`);
  }
  moduleEntry ||= script && attributes.type === "module";
  stylesheet ||= css;
}
if (!moduleEntry || !stylesheet) throw new Error("Missing SPA module entry or stylesheet");
await Bun.write(index, html);
