import type { BaseLayoutProps } from "@fumadocs/base-ui/layouts/shared";
import { i18n } from "./i18n";
import { kipivoAppOrigin, type DocsLocale } from "./site";

export function baseOptions(locale: DocsLocale): BaseLayoutProps {
  const appUrl = kipivoAppOrigin();
  return {
    i18n,
    nav: {
      title: locale === "zh" ? "Kipivo 文档" : "Kipivo Docs",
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
