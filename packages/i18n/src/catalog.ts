import { defineLocale } from "@voidmix/intl/core";
import { defaultLocale, locales } from "./index.js";
import en from "./messages/en/shared.json" with { type: "json" };
import zh from "./messages/zh-CN/shared.json" with { type: "json" };

export const shared = { en, "zh-CN": defineLocale<typeof en>()(zh) };
export const catalogOptions = { locales, defaultLocale, fallbackLoading: "eager" } as const;
