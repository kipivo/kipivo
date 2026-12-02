import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { ScrollArea } from "@kipivo/ui";
import { PlanSteps } from "@kipivo/ui/components/agent";
import { isValidElement, memo, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CopyTextButton } from "../copy-text-button";

function safeHref(value: string) {
  if (!/^(?:https?:\/\/|mailto:)/i.test(value)) return undefined;
  try {
    return new URL(value).href;
  } catch {
    return undefined;
  }
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const { t } = useLocale();
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children)
    ? children.props
    : null;
  const language = code?.className?.match(/(?:^|\s)language-([^\s]+)/)?.[1];
  const value = typeof code?.children === "string" ? code.children.replace(/\n$/, "") : "";
  return (
    <div className="min-w-0 rounded-control border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-2 py-1 text-xs text-muted-foreground">
        <span className="font-mono wrap-anywhere">{language ?? t(m.markdownCode)}</span>
        <CopyTextButton text={value} label={t(m.copyCode)} />
      </div>
      <ScrollArea label={language ?? t(m.markdownCode)}>
        <pre className="min-w-max px-3 py-2 font-mono text-xs leading-relaxed">{children}</pre>
      </ScrollArea>
    </div>
  );
}

function MarkdownTable({ children }: { children?: ReactNode }) {
  const { t } = useLocale();
  return (
    <ScrollArea
      label={t(m.markdownTable)}
      className="max-w-full rounded-control border border-border"
    >
      <table className="w-max min-w-full border-collapse text-left text-xs sm:text-sm">
        {children}
      </table>
    </ScrollArea>
  );
}

const components: Components = {
  a: ({ href, children }) =>
    href ? (
      <a
        className="text-accent-foreground underline underline-offset-2"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ alt }) => <span>{alt}</span>,
  h1: ({ children }) => <h1 className="text-lg font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="text-base font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="font-semibold">{children}</h3>,
  ul: ({ children, className }) => (
    <ul className={`list-disc space-y-1 ps-5 ${className ?? ""}`}>{children}</ul>
  ),
  ol: ({ start, children }) => (
    <ol start={start} className="list-decimal space-y-1 ps-5">
      {children}
    </ol>
  ),
  blockquote: ({ children }) => (
    <blockquote className="border-s-2 border-border ps-3 text-muted-foreground">
      {children}
    </blockquote>
  ),
  pre: CodeBlock,
  code: ({ children, className }) => <code className={className}>{children}</code>,
  table: MarkdownTable,
  th: ({ children, style }) => (
    <th
      scope="col"
      style={style}
      className="border-b border-border bg-card px-3 py-1 font-semibold"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border-t border-border px-3 py-1">
      {children}
    </td>
  ),
};

const planComponents: Components = {
  ...components,
  ol: ({ start, children }) => <PlanSteps start={start}>{children}</PlanSteps>,
};

export const BotMarkdown = memo(function BotMarkdown({
  content,
  plan = false,
}: {
  content: string;
  plan?: boolean;
}) {
  return (
    <div className="min-w-0 max-w-full space-y-2 [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-card [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:font-mono">
      <Markdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url, key) => (key === "href" ? safeHref(url) : undefined)}
        components={plan ? planComponents : components}
      >
        {content}
      </Markdown>
    </div>
  );
});
