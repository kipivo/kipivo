import type { LocaleMessages } from "@voidmix/intl/core";
import { formatMessage } from "@voidmix/intl/format";
import commonEn from "../../../../locales/en/common.json" with { type: "json" };
import desktopEn from "../../../../locales/en/desktop.json" with { type: "json" };
import commonZh from "../../../../locales/zh-CN/common.json" with { type: "json" };
import desktopZh from "../../../../locales/zh-CN/desktop.json" with { type: "json" };

export const languageNames = { "zh-CN": commonZh.languageName, en: commonEn.languageName };
export type Locale = keyof typeof languageNames;
export type Theme = "system" | "light" | "dark";

function createLabels(
  locale: Locale,
  common: LocaleMessages<typeof commonEn>,
  desktop: LocaleMessages<typeof desktopEn>,
) {
  // Format only UI messages. Task templates contain literal {{date}} and {{project}} tokens.
  const counted = (template: string) => (count: number) =>
    formatMessage(locale, template, { count });
  const { files, planner } = desktop;
  const line = counted(files.line);

  return {
    ...desktop,
    // The desktop has its own edit and signOut labels. Select shared messages explicitly.
    account: common.account,
    groupAccount: common.account,
    localProfile: common.localProfile,
    signedIn: common.signedIn,
    model: common.model,
    inspectorProject: common.project,
    inspectorModel: common.model,
    onboardingNext: common.continue,
    openProject: common.openProject,
    capWorkspaceWrite: common.workspaceWrite,
    refresh: common.refresh,
    reject: common.reject,
    rejected: common.rejected,
    close: common.close,
    cancel: common.cancel,
    retry: common.retry,
    copied: common.copied,
    searchSettings: common.searchSettings,
    noMatchingSettings: common.noMatchingSettings,
    sectionDetails: common.sectionDetails,
    sectionSecurity: common.sectionSecurity,
    sectionAppearance: common.sectionAppearance,
    sectionPersonalization: common.sectionPersonalization,
    sectionSystem: common.sectionSystem,
    saveWebSearchKey: common.saveWebSearchKey,
    removeWebSearchKey: common.removeWebSearchKey,
    savingPreferences: common.savingPreferences,
    appearance: common.preferences,
    preferences: common.preferences,
    followSystem: common.followSystem,
    language: common.language,
    dark: common.dark,
    light: common.light,
    system: common.system,
    autoWritesMore: counted(desktop.autoWritesMore),
    savedConnectionCount: counted(desktop.savedConnectionCount),
    codeLines: counted(desktop.codeLines),
    planner: {
      ...planner,
      daily: common.daily,
      paused: common.paused,
      edit: common.edit,
      everyMinutes: counted(planner.everyMinutes),
    },
    files: {
      ...files,
      edit: common.edit,
      remaining: counted(files.remaining),
      overBudget: counted(files.overBudget),
      hiddenRecords: counted(files.hiddenRecords),
      line,
      lines: (start: number, end: number) =>
        start === end ? line(start) : formatMessage(locale, files.lines, { start, end }),
      column: counted(files.column),
      record: counted(files.record),
      records: (count: number, total: number) =>
        formatMessage(locale, files.records, { count, total }),
      selectedRecords: counted(files.selectedRecords),
      recordLimit: counted(files.recordLimit),
      toDraft: counted(files.toDraft),
    },
  };
}

export const en = createLabels("en", commonEn, desktopEn);
export const zh = createLabels("zh-CN", commonZh, desktopZh);
export type Labels = typeof en;

const catalogs: Record<Locale, Labels> = { en, "zh-CN": zh };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && Object.hasOwn(languageNames, value);
}

export const labels = (locale: Locale) => (isLocale(locale) ? catalogs[locale] : en);

export function errorKey(reason: unknown): keyof typeof en.errors {
  const message = reason instanceof Error ? reason.message : String(reason);
  return (
    (Object.keys(en.errors).find((k) => message.includes(k)) as
      | keyof typeof en.errors
      | undefined) ?? "UNKNOWN"
  );
}

export function localeFor(saved: string | null, language: string): Locale {
  if (isLocale(saved)) return saved;
  return language.startsWith("zh") ? "zh-CN" : "en";
}

export function preferred(key: string) {
  try {
    return localStorage.getItem("kipivo." + key);
  } catch {
    return null;
  }
}

export function savePreference(key: string, value: string) {
  try {
    localStorage.setItem("kipivo." + key, value);
  } catch {
    /* The current window still follows the selected preference. */
  }
}
