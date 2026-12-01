import type { BaseLayoutProps } from "@fumadocs/base-ui/layouts/shared";
import { i18n } from "./i18n";
import { kipivoAppOrigin, type DocsLocale } from "./site";

function DocsBrand({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2 font-semibold">
      <svg aria-hidden viewBox="0 0 512 512" className="size-5 shrink-0" fill="none">
        <rect width="512" height="512" rx="124" fill="#111112" />
        <g stroke="#FF6B4A" strokeWidth="72" strokeLinecap="round" strokeLinejoin="round">
          <line x1="148" y1="138" x2="148" y2="388" />
          <line x1="272" y1="156" x2="148" y2="280" />
          <line x1="187" y1="248" x2="298" y2="388" />
        </g>
        <circle cx="368" cy="128" r="40" fill="#FFB02E" />
      </svg>
      <span>{label}</span>
    </span>
  );
}

export function baseOptions(locale: DocsLocale): BaseLayoutProps {
  const appUrl = kipivoAppOrigin();
  const label = locale === "zh" ? "Kipivo 文档" : "Kipivo Docs";
  return {
    i18n,
    nav: {
      title: <DocsBrand label={label} />,
      url: `/${locale}`,
    },
    githubUrl: "https://github.com/kipivo/kipivo",
    links: [
      {
        text: locale === "zh" ? "控制台" : "Console",
        url: `${appUrl}/console`,
        external: true,
      },
    ],
  };
}
