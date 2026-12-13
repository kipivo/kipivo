import { defineLocale, defineMessages, readErrorCode } from "@voidmix/intl/core";

export const locales = ["en", "zh-CN"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale = "en";
export const storageKey = "kipivo.locale";

const en = defineMessages({
  language: "Language",
  theme: "Appearance",
  themeLight: "Light",
  themeDark: "Dark",
  themeSystem: "System",
  signIn: "Sign In",
  signUp: "Create Account",
  signOut: "Sign Out",
  approve: "Approve",
  deny: "Deny",
  cancel: "Cancel",
  revoke: "Revoke",
  offline: "Offline",
  connected: "Connected",
  refresh: "Refresh",
  email: "Email",
  password: "Password",
  fullName: "Full name",
  authErrors: {
    credentials: "The email or password is incorrect.",
    exists: "An account already uses this email. Try signing in.",
    invalidEmail: "Enter a valid email address.",
    invalidName: "Enter a name of up to 80 characters.",
    passwordLength: "Use 10 to 128 characters for your password.",
    passwordRequired: "Enter your password.",
    delivery: "Email delivery is unavailable. Try again later.",
    invalidLink: "This sign-in link is invalid or has expired.",
    invalidReset: "This reset link is invalid or has expired.",
    provider: "This sign-in provider is unavailable. Try email instead.",
    failed: "Unable to sign in or create an account. Please try again.",
  },
});
const zh = defineLocale<typeof en>()({
  language: "语言",
  theme: "外观主题",
  themeLight: "浅色",
  themeDark: "深色",
  themeSystem: "跟随系统",
  signIn: "登录",
  signUp: "创建账号",
  signOut: "退出登录",
  approve: "批准",
  deny: "拒绝",
  cancel: "取消",
  revoke: "撤销设备",
  offline: "离线",
  connected: "已连接",
  refresh: "刷新",
  email: "邮箱",
  password: "密码",
  fullName: "姓名",
  authErrors: {
    credentials: "邮箱或密码不正确。",
    exists: "此邮箱已注册，请直接登录。",
    invalidEmail: "请输入有效的邮箱地址。",
    invalidName: "请输入姓名，最多 80 个字符。",
    passwordLength: "密码长度须为 10 至 128 个字符。",
    passwordRequired: "请输入密码。",
    delivery: "邮件服务暂不可用，请稍后重试。",
    invalidLink: "登录链接无效或已过期。",
    invalidReset: "密码重置链接无效或已过期。",
    provider: "此登录方式暂不可用，请使用邮箱登录。",
    failed: "登录或注册失败，请重试。",
  },
});
export const common = { en, "zh-CN": zh };

export type AuthErrorKey = `common.authErrors.${keyof typeof en.authErrors}`;

const authErrors = {
  EMAIL_EXISTS: "exists",
  INVALID_CREDENTIALS: "credentials",
  INVALID_EMAIL: "invalidEmail",
  INVALID_MAGIC_LINK: "invalidLink",
  INVALID_RESET_TOKEN: "invalidReset",
  EMAIL_DELIVERY_UNAVAILABLE: "delivery",
  OAUTH_NOT_CONFIGURED: "provider",
  OAUTH_START_FAILED: "provider",
} as const satisfies Record<string, keyof typeof en.authErrors>;

export function authErrorKey(error: unknown) {
  const code = readErrorCode(error);
  const key =
    code && Object.hasOwn(authErrors, code)
      ? authErrors[code as keyof typeof authErrors]
      : "failed";
  return `common.authErrors.${key}` as const;
}
