import { defineI18n } from "fumadocs-core/i18n";
import { defineI18nUI } from "@fumadocs/base-ui/i18n";

export const i18n = defineI18n({
  defaultLanguage: "en",
  languages: ["en", "zh"],
  parser: "dir",
  hideLocale: "never",
});

export const i18nUI = defineI18nUI(i18n, {
  en: {
    displayName: "English",
  },
  zh: {
    displayName: "简体中文",
    search: "搜索文档",
    searchNoResult: "没有找到相关文档",
    toc: "本页目录",
    tocNoHeadings: "暂无目录",
    lastUpdate: "最后更新于",
    chooseLanguage: "选择语言",
    nextPage: "下一页",
    previousPage: "上一页",
    chooseTheme: "切换主题",
    editOnGithub: "在 GitHub 上编辑",
  },
});
