export type Locale = "en" | "zh-CN";

const DICTIONARIES = {
  en: {
    "common.signIn": "Sign In",
    "common.signUp": "Create Account",
    "common.signOut": "Sign Out",
    "common.approve": "Approve",
    "common.deny": "Deny",
    "common.cancel": "Cancel",
    "common.revoke": "Revoke",
    "common.offline": "Offline",
    "common.connected": "Connected",
  },
  "zh-CN": {
    "common.signIn": "登录",
    "common.signUp": "创建账号",
    "common.signOut": "退出登录",
    "common.approve": "批准",
    "common.deny": "拒绝",
    "common.cancel": "取消",
    "common.revoke": "撤销设备",
    "common.offline": "离线",
    "common.connected": "已连接",
  },
} as const;

export type TranslationKey = keyof (typeof DICTIONARIES)["en"];

export function createTranslator(locale: Locale) {
  const dict = DICTIONARIES[locale];
  return (key: TranslationKey): string => dict[key];
}
