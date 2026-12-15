import Markdown from "react-markdown";
import gfm from "remark-gfm";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import go from "highlight.js/lib/languages/go";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import "highlight.js/styles/github-dark.css";
for (const [name, grammar] of Object.entries({ javascript, typescript, go, python, bash, json }))
  hljs.registerLanguage(name, grammar);

export default function MarkdownBody({ text }: { text: string }) {
  return (
    <div className="space-y-3 [&_a]:text-accent [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-3 [&_h1]:text-lg [&_h2]:text-base [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_pre]:overflow-auto [&_pre]:rounded-xl [&_pre]:bg-[#0d1117] [&_pre]:p-3 [&_pre]:text-[#e6edf3] [&_code]:text-[13px] [&_table]:block [&_table]:overflow-auto [&_td]:border [&_td]:border-line [&_td]:p-2 [&_th]:p-2">
      <Markdown
        skipHtml
        remarkPlugins={[gfm]}
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) => {
            try {
              const url = new URL(href ?? "");
              if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password)
                return (
                  <a href={url.href} target="_blank" rel="noreferrer noopener">
                    {children}
                  </a>
                );
            } catch {
              /* Plain text for unsafe or relative links. */
            }
            return <span>{children}</span>;
          },
          code: ({ className, children }) => {
            const language = /language-([\w-]+)/.exec(className ?? "")?.[1];
            if (
              !language ||
              !hljs.getLanguage(language) ||
              typeof children !== "string" ||
              children.length > 50000
            )
              return <code>{children}</code>;
            // Only the local highlighter's escaped output is rendered. Raw Markdown HTML is disabled.
            return (
              <code
                dangerouslySetInnerHTML={{
                  __html: hljs.highlight(children, { language, ignoreIllegals: true }).value,
                }}
              />
            );
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
