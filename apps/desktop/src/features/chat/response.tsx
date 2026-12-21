import { useTranslations } from "@kipivo/i18n/desktop";
import { Check, Copy } from "lucide-react";
import { memo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

// Keep model output inert. In particular, never load remote images or navigate the native webview.
const elements = [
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

// Streaming a reply should not reparse the Markdown of every previous turn.
export default memo(function Response({ text }: { text: string }) {
  const t = useTranslations("app");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setError(false);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(true);
    }
  }

  return (
    <div className="response leading-[1.65] wrap-anywhere">
      <Markdown allowedElements={elements} unwrapDisallowed skipHtml remarkPlugins={[remarkGfm]}>
        {text}
      </Markdown>
      <button
        className="tool mt-3 -ml-1.75 inline-flex px-1.75"
        aria-label={t(copied ? "copied" : "copyResponse")}
        title={t("copyResponse")}
        onClick={() => void copy()}
      >
        {copied ? <Check /> : <Copy />}
      </button>
      {error && <span role="status">{t("copyManually")}</span>}
    </div>
  );
});
