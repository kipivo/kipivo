import { defineLocale } from "@voidmix/intl/core";
import commonEn from "../../../locales/en/common.json" with { type: "json" };
import webEn from "../../../locales/en/web.json" with { type: "json" };
import commonZh from "../../../locales/zh-CN/common.json" with { type: "json" };
import webZh from "../../../locales/zh-CN/web.json" with { type: "json" };

const en = { ...webEn, common: commonEn };
const zh = defineLocale<typeof en>()({ ...webZh, common: commonZh });
export const messages = { en, "zh-CN": zh };
