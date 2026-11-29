import { createElement, Fragment, type ReactNode } from "react";

type Markup = string | { tag: string; children: Markup[] };
type Renderer = (children: ReactNode) => ReactNode;

function parseMarkup(text: string): Markup[] {
  const root: Markup[] = [];
  const stack: { tag: string; children: Markup[]; start: number }[] = [];
  const children = () => stack.at(-1)?.children ?? root;
  let offset = 0;
  for (const match of text.matchAll(/<(\/?)([A-Za-z][\w-]*)(\/?)>/g)) {
    const [token, closing, tag, selfClosing] = match;
    const index = match.index;
    if (index > offset) children().push(text.slice(offset, index));
    offset = index + token.length;
    if (closing) {
      if (stack.at(-1)?.tag !== tag || selfClosing) {
        children().push(token);
      } else {
        const { children: nested } = stack.pop()!;
        children().push({ tag: tag!, children: nested });
      }
    } else if (selfClosing) {
      children().push({ tag: tag!, children: [] });
    } else {
      stack.push({ tag: tag!, children: [], start: index });
    }
  }
  if (stack.length) root.push(text.slice(stack[0]!.start));
  else if (offset < text.length) root.push(text.slice(offset));
  return root;
}

export function stripMarkup(text: string): string {
  function flatten(nodes: Markup[]): string {
    return nodes.map((node) => (typeof node === "string" ? node : flatten(node.children))).join("");
  }
  return flatten(parseMarkup(text));
}

export function renderMarkup(
  text: string,
  renderers: Readonly<Record<string, Renderer>>,
): ReactNode {
  function render(nodes: Markup[]): ReactNode {
    return nodes.map((node, index) => {
      if (typeof node === "string") return node;
      const children = render(node.children);
      const renderer = Object.hasOwn(renderers, node.tag) ? renderers[node.tag] : undefined;
      return createElement(Fragment, { key: index }, renderer ? renderer(children) : children);
    });
  }
  return render(parseMarkup(text));
}
