import { createElement } from "react";
import type { Options } from "react-markdown";
import remarkGfm from "remark-gfm";

// Replies can contain untrusted project content. Keep HTML escaped and render
// links and image descriptions as text without navigating or fetching assets.
export const replyMarkdown: Options = {
  remarkPlugins: [remarkGfm],
  components: {
    a: ({ children, href }) =>
      createElement("span", null, children, href && children !== href ? " (" + href + ")" : null),
    img: ({ alt }) => alt ?? "",
    table: ({ children }) =>
      createElement("div", { className: "bot-table" }, createElement("table", null, children)),
  },
};
