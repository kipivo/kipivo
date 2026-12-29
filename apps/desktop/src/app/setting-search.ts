import type { Labels } from "../i18n/index.js";
import type { Panel } from "./controller.js";

export const localSetupKeywords = [
  "local setup",
  "file change statistics",
  "file changes",
  "line counts",
  "本机配置",
  "文件变更统计",
  "增删行",
] as const;

type Target = { panel: Panel; label: string; target: string; keywords: string };
export function settingResults(t: Labels, query: string) {
  const rows: [Panel, string, string, string][] = [
    ["appearance", t.theme, "theme", "theme light dark system 主题 深色 浅色 外观"],
    ["appearance", t.language, "language", "language english chinese 中文 英文 语言"],
    ["appearance", t.sendShortcut, "sendShortcut", "send shortcut enter 发送 快捷键"],
    ["appearance", t.terminalFontSize, "terminalFontSize", "terminal font size 终端 字体 字号"],
    ["appearance", t.terminalShell, "terminalShell", "terminal shell 终端 shell"],
    ["appearance", t.expandTools, "expandTools", "tool steps 工具步骤 展开"],
    [
      "appearance",
      t.customInstructions,
      "customInstructions",
      "prompt instructions 个性化 指令 提示词",
    ],
    ["account", t.webSearchTitle, "webSearch", "deepseek web search 网页搜索 密钥"],
    ["account", t.account, "", "account login sign in email 账号 登录"],
    ["models", t.models, "", "api key provider 模型 连接 服务商 openai"],
    ["agent", t.localTools, "tools", "local tools codex pi cli 本地工具 命令行"],
    ["agent", "ACP", "acp", "external agent acp 外部智能体"],
    [
      "agent",
      t.commandSearchDirs,
      "commandSearchDirs",
      "command search path bin directory folder 命令 搜索 目录 路径",
    ],
    ["data", t.history, "history", "history 历史记录"],
    ["data", t.sectionBackup, "backup", "backup export import 备份 导出 导入"],
    ["data", t.localSetup, "localSetup", localSetupKeywords.join(" ")],
    ["data", t.dataPrivacy, "", "data privacy 隐私 数据"],
    ["access", t.rights, "", "permissions write browser 权限 浏览器 写入"],
  ];
  const term = query.trim().toLowerCase();
  return rows
    .map(([panel, label, target, keywords]): Target => ({ panel, label, target, keywords }))
    .filter((r) => term && (r.label + " " + r.keywords).toLowerCase().includes(term));
}
