# Kipivo

[English](README.md) · **简体中文**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

Kipivo 是一个开源、本地优先（Local-First）的 AI 工程控制面。你可以将编码任务派发到自己信任的本机电脑（或可选的云端隔离 Sandbox），由控制面实时汇集执行事件、检查结果与 Diff 证据，并通过 **Web、Desktop 或 Mobile** 随时审阅、干预并决定是否合并。

---

## 整体架构

```text
Web / Desktop / Mobile / IM（Telegram · Slack · Discord · 飞书）
                            │
                            ▼  oRPC + SSE + Better Auth（Passkey / 2FA）
        控制面（Bun · Hono · PostgreSQL 17 · Redis 7）
                            │
              ┌─────────────┴─────────────┐
              ▼  鉴权 WebSocket            ▼  可选托管云端
   本机 Runner（kipivod, Rust）      Fly / Docker Sandbox
   • ~/.kipivo/worktrees 隔离执行    • 加密卷与自动休眠恢复
   • 从 base_sha 读取 .kipivo.toml   • 浏览器人工接管租约
   • 服务端禁止下发可执行命令字段     • 可选 Credits 计费闭环
```

---

## 核心能力

- **本地优先 Proof-of-Work**：Rust 编写的 `kipivod` 在隔离 Git Worktree 中运行编码 Agent，严格从 `base_sha` 读取 `.kipivo.toml` 执行检查，实时回传原始终端日志与分阶段耗时，支持 `squash`、`rebase`、`merge`、`keep_branch` 本地交付与 Checkpoint 恢复。
- **运行中可控与证据审核**：三档派活（`Run` / `Analyze` / `Wait for Go`）、双栏/单栏 Diff 与行级批注打回、AI 一键解冲突、实时 `Steer` / `Queue` 干预、运行中三类交互审批（Permission Diff / Question / Plan）、非阻塞多 Subagent，以及终端 Agent Hooks（`Away` 离开模式）。
- **三端原生体验**：
  - **Web**：TanStack Start SSR 应用，Airy Precision 浅色/OLED 深色主题、`Cmd+K` 命令面板、Prompt Links（超 8 KiB 自动生成私密短链接）与 6 栏设置中心。
  - **Desktop（Tauri 2）**：内嵌本机守护进程管理、原生仓库绑定、Spotlight 式悬浮快捷派活框（`Cmd/Ctrl+Shift+K`，支持剪贴板/截屏附件）与系统托盘待审入口。
  - **Mobile（Expo）**：原生 4-Tab 架构、语音派活草稿、系统分享面板预填、Android 持久进度通知、离线草稿队列与 Diff 缓存、锁屏快捷审批推送。
- **开放自动化与外部生态**：多 IM 渠道（Telegram、Slack、Discord、飞书）、入站签名 Webhooks、OAuth 2.1 反向 MCP Server（`/mcp`）、GitHub/Linear/Jira Issue 双向同步、精选 Connector/Skill 目录、Routines 定时任务与工作区隔离 Memory。
- **团队协作与生产运维**：多 Workspace 与 RBAC（`owner` / `maintainer` / `member`）、Passkey + 2FA、敏感路径与 `auto` 智能审批、全维用量大盘与 80%/100% 预警、可选 Stripe + Credits 计费、受控 `/ops` 内部运维台、Prometheus `/metrics` 与 `evlog` 脱敏结构化日志。

---

## 快速开始

### 1. 本地开发环境

前置依赖：[Bun](https://bun.sh)（版本见 `package.json`）、[rustup](https://rustup.rs)（工具链见 `rust-toolchain.toml`）与 Docker Compose。

```sh
git clone https://github.com/kipivo/kipivo.git
cd kipivo
bun install --frozen-lockfile
bun run lefthook install
docker compose up -d --wait
bun run db:migrate
KIPIVO_DEV_LOGIN=1 bun run dev
```

PostgreSQL 17 和 Redis 7 默认仅监听本机（开发用户名/密码/库名均为 `kipivo`）。提交改动前请确保全量质量门禁通过：

```sh
bun run check
```

### 2. 连接本机 Runner（CLI）

直接从 GitHub Releases 安装预编译 CLI（macOS / Linux）：

```sh
curl -fsSL https://github.com/kipivo/kipivo/releases/download/cli-v0.0.1-alpha.1/install.sh | sh -s -- kipivo/kipivo cli-v0.0.1-alpha.1
```

完成设备登录、绑定仓库并启动守护进程：

```sh
kipivo login --api https://your-kipivo-domain.example
cd /path/to/your/repo
kipivo link
kipivo daemon
```

遇到本机连接或配置问题时，可运行脱敏诊断与日志追踪（日志时间戳为 UTC Unix 毫秒）：

```sh
kipivo doctor --json
kipivo logs --follow
```

### 3. 自托管与生产部署

- **Docker Compose + Caddy（单机自托管）**：[infra/selfhost/README.md](infra/selfhost/README.md)
- **Railway（多服务托管部署）**：[infra/railway/README.md](infra/railway/README.md)
- **Mobile 真机开发与打包**：[apps/mobile/README.md](apps/mobile/README.md)

---

## 仓库结构

| 路径                | 说明                                                                    |
| ------------------- | ----------------------------------------------------------------------- |
| `apps/api`          | 控制面后端（Bun、Hono、oRPC、Drizzle ORM、Better Auth、Postgres/Redis） |
| `apps/web`          | Web 应用（TanStack Start SSR，公开官网/法务/登录 + `/console`）         |
| `docs`              | 独立静态文档站（`docs.kipivo.com`，TanStack Start + Fumadocs SSG）      |
| `apps/desktop`      | 桌面应用（Tauri 2 + 共享 Web 控制台）                                   |
| `apps/mobile`       | 移动应用（Expo / React Native）                                         |
| `crates/runner`     | Rust 本机执行引擎（`kipivod`）、Worktree 隔离、执行器适配与 WS 客户端   |
| `crates/cli`        | `kipivo` CLI（`login`、`link`、`daemon`、`doctor`、`logs`、`backup`）   |
| `packages/protocol` | 共享 Zod 契约、Run 状态机与 Runner WS 双向测试夹具                      |
| `packages/client`   | 平台无关 oRPC + SSE 客户端与 TanStack Query 封装                        |
| `packages/i18n`     | 中英双语（`en` / `zh`）Paraglide 文案目录                               |
| `packages/ui`       | Web/Desktop 共享原子组件（`@base-ui/react`、Tailwind v4、`motion`）     |
| `packages/blocks`   | Web/Desktop 共享控制台业务区块（Bot、Diff 审核、Settings、Inbox 等）    |
| `infra/`            | 自托管 Compose/Caddy、Railway 部署说明与 Sandbox 容器配置               |

---

## 文档导航

- [系统架构](ARCHITECTURE.md) — 安全边界、数据模型、状态机与通信协议
- [工程约束](AGENTS.md) — 仓库规范、三层包依赖边界与质量门禁
- [设计系统](DESIGN.md) — Airy Precision 视觉规范、排版、动效与无障碍要求
- [路线图与里程碑](PLAN.md) — 已完成里程碑（`M0–M25`）、发布闸门与远期 RFC
- [API 文档](apps/api/README.md) · [Client SDK](packages/client/README.md)
- [参与贡献](CONTRIBUTING.md) · [安全策略](SECURITY.md)

---

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源。
