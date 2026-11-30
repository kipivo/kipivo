# Affect UI 迁移与 CSS 组织

Affect UI 的 Button、Dialog、Select 和 Dropdown Menu 将各自的样式作为 TSX 内的 CSS 字符串注入。Kipivo 通过组件的 Tailwind utilities 实现这些视觉规则。现有组件接口、变体、尺寸和交互语义以 `@kipivo/ui` 为准，由 Base UI 管理交互状态。

## 样式归属与加载顺序

```text
packages/ui/src/
├── theme.css     # Tailwind 入口、明暗主题、设计 tokens
└── components/   # 组件接口、Base UI 组合、Tailwind utilities
```

- 组件的布局、外观、状态和动效写成静态 Tailwind 类名。Button、Badge 等有变体的组件用 `cva`，组件通过 `cn` 合并调用方的同类 utility。
- 可复用的字段样式和选中态放在 `control-styles.ts`，浮层表面和动效放在 `overlay-styles.ts`。Web 和 Desktop 通过 `app.css` → `@kipivo/blocks/console.css` → `@kipivo/ui/theme.css` 进入同一条 Tailwind 构建链。

## 变量、主题与动效

- Kipivo 已有的 `--popover`、`--border`、`--ring`、`--kip-*` 等语义变量继续由 `theme.css` 提供。例如从 Affect UI 提取菜单时，将底色、边线和焦点色分别接到 `--popover`、`--border` 和 `--ring`。
- 渐变色阶、入场位移、局部阴影等组件专用值留在对应组件文件，需要变量时使用 `--kip-<component>-*`，需要关键帧时使用 `kip-<component>-*`。当两个真实组件采用同一项设计规则时，再考虑把它提升为共享 token。需要由 Tailwind 生成 utility 的共享 token 使用现有 `@theme`。
- 弹层的变量和样式绑定到实际 Portal 中的 `Popup` / `Backdrop`，使用主题根提供的 token。显式浅色、显式深色和跟随系统分别验收。局部主题预览若需覆盖 Portal，也验收其容器的主题继承。
- 弹层用 `data-starting-style` / `data-ending-style` 触发过渡。空间移动和缩放放在 `prefers-reduced-motion: no-preference`，无动画时也要直接显示最终状态、保留焦点和选中反馈。

## 迁移批次

| 批次 | 组件                                          | 视觉与交互验收                                                                                                   |
| ---- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1    | Button、Dialog                                | 渐变边缘和按压、弹窗面板与遮罩。用新建工作区检验初始焦点、Escape 回焦、重开清空和提交。                          |
| 2    | Input、Textarea、Badge、Separator、ScrollArea | 字段内阴影、徽标边线、分隔线和滚动条。保留控件高度、状态语义和滚动区域的键盘访问。                               |
| 3    | Select、DropdownMenu、Popover、Tooltip        | 弹层阴影、方向动效和菜单滑动高亮。验收窄窗口碰撞翻转、键盘高亮和选项状态。                                       |
| 4    | Tabs、Command、Toast、Notice、Shell           | 滑动选中线、命令结果高亮、Toast 堆叠和退场，以及应用外壳表面。Toast 沿用成功 5 秒、错误手动关闭、最多显示 3 条。 |

组件接口通过 `@kipivo/ui` 和现有子路径公开。

## 构建与验证

- Playwright 组件 fixture 由测试装配，复用 Web 开发服务和共享 CSS。生产 Web 构建验证 fixture 路径和内容未发布。
- `bun run check`、Web 与 Desktop 生产构建及 `bun run test:e2e` 均通过。Playwright 共 26 项通过，覆盖明暗主题、跟随系统、窄窗口和减少动态。
- macOS Tauri 原生构建通过。独立的本地测试窗口加载 Desktop 生产 CSS，核对了 580 px 下的明暗主题、跟随系统、Popover 翻转、Tabs 和 Toast。减少动态通过在测试窗口强制匹配对应 CSS 分支复验，系统偏好未改动。
- 生产 `app-*.css` 用 `gzip -cn` 测量。组件全部改用 Tailwind 后，Web 为 12,647 字节，Desktop 为 12,158 字节。迁移前基线 `057448a` 分别为 9,526 和 9,175 字节。

相关约束见 [ARCHITECTURE.md](../ARCHITECTURE.md)、[DESIGN.md](../DESIGN.md) 和 [M14](./m14-design-system-release.md)。
