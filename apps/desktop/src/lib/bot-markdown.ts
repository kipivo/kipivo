import { createElement } from "react";
import type { MarkdownProps } from "@voidmix/ui/integrations/markdown";
import remarkGfm from "remark-gfm";

// Replies can contain untrusted project content. Ignore raw HTML and render
// links and image descriptions as text without navigating or fetching assets.
export const replyMarkdown: Omit<MarkdownProps, "children"> = {
  links: "text",
  images: false,
  unstyled: true,
  className: "bot-markdown",
  remarkPlugins: [remarkGfm],
  components: {
    table: ({ children }) =>
      createElement("div", { className: "bot-table" }, createElement("table", null, children)),
  },
};
