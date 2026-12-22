import { useTranslations } from "@kipivo/i18n/desktop";
import { Check, Copy, Quote } from "lucide-react";
import {
  isValidElement,
  memo,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

// Keep model output inert. In particular, never load remote images or navigate the native webview.
const elements = [
  "a",
  "p",
  "code",
  "pre",
  "em",
  "strong",
  "del",
  "ul",
  "ol",
  "li",
  "blockquote",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

function safeHref(href?: string) {
  if (!href) return null;
  try {
    const parsed = new URL(href);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    )
      return href;
  } catch {
    return null;
  }
  return null;
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

function InertLink({ href, children }: ComponentPropsWithoutRef<"a">) {
  const safe = safeHref(href);
  const label = textOf(children).trim();
  const showHref = safe && label !== safe && label !== safe.replace(/\/$/, "");
  return (
    <span>
      {children}
      {showHref && (
        <>
          {" "}
          <span className="text-[0.9em] text-secondary">({safe})</span>
        </>
      )}
    </span>
  );
}

function CodeBlock({ children }: ComponentPropsWithoutRef<"pre">) {
  const t = useTranslations("app");
  const pre = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [copied, setCopied] = useState(false);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copyCode() {
    const raw = (pre.current?.textContent ?? "").replace(/\n$/, "");
    if (!raw) return;
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fall back silently; the response-level copy button already reports clipboard errors.
    }
  }

  return (
    <div className="code-block group/code relative">
      <pre ref={pre}>{children}</pre>
      <button
        type="button"
        className="tool absolute top-2 right-2 min-h-7 bg-surface/90 px-1.75 py-1 opacity-0 shadow-xs backdrop-blur-xs group-hover/code:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        aria-label={t(copied ? "copied" : "copyCode")}
        title={t("copyCode")}
        onClick={() => void copyCode()}
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </div>
  );
}

const components = {
  a: InertLink,
  pre: CodeBlock,
};

// Streaming a reply should not reparse the Markdown of every previous turn.
export default memo(function Response({
  text,
  quote,
}: {
  text: string;
  quote?: (text: string) => void;
}) {
  const t = useTranslations("app");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setError(false);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(true);
    }
  }

  return (
    <div className="response leading-[1.65] wrap-anywhere">
      <Markdown
        allowedElements={elements}
        unwrapDisallowed
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={components}
      >
        {text}
      </Markdown>
      <button
        type="button"
        className="tool mt-3 -ml-1.75 inline-flex px-1.75"
        aria-label={t(copied ? "copied" : "copyResponse")}
        title={t("copyResponse")}
        onClick={() => void copy()}
      >
        {copied ? <Check /> : <Copy />}
      </button>
      {quote && (
        <button
          type="button"
          className="tool mt-3 inline-flex px-1.75"
          aria-label={t("timeline.quote")}
          title={t("timeline.quote")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            const selection = window.getSelection();
            const excerpt =
              selection?.anchorNode &&
              selection.focusNode &&
              e.currentTarget.parentElement?.contains(selection.anchorNode) &&
              e.currentTarget.parentElement.contains(selection.focusNode)
                ? selection.toString().trim()
                : "";
            quote(excerpt || text);
          }}
        >
          <Quote />
        </button>
      )}
      {error && <span role="status">{t("copyManually")}</span>}
    </div>
  );
});
