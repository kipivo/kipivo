# Kipivo Mobile

Expo SDK 58 使用 Expo Router、React Native 和 iOS SwiftUI 控件。点击「登录」后，App 在系统浏览器打开 `/mobile-sign-in`。Web、Desktop 和 Mobile 共用邮箱密码登录，实例启用 GitHub OAuth 后也可选择 GitHub。确认连接后，`kipivo-mobile://auth/callback` 只回传一次性 PKCE code 和 state。App 校验 state 并兑换 Bearer 会话，再按控制面 origin 存入 SecureStore。升级旧版移动端后需重新登录。移动端通过 `@kipivo/client` 发送带签名的 Bearer 凭证，使用 `expo/fetch` 读取 SSE 流，在回到前台时刷新活跃查询。

## 开发构建

从仓库根目录运行 `bun install`。在 `apps/mobile` 配置 `EXPO_PUBLIC_API_URL`，值是手机能访问的 Web 与 API 共用的 HTTPS origin。实例管理员可用 `KIPIVO_ALLOW_SIGNUP=0` 或 `false` 关闭邮箱注册，或用 `KIPIVO_ALLOWED_EMAILS` 设置逗号分隔、不区分大小写的注册白名单。启动 API 前运行 `bun run db:migrate`。

1. 用 `bunx eas-cli whoami` 确认已登录并可访问现有关联的 `kipivo/kipivo` Expo 项目。
2. 在 Expo 项目里为 iOS 配置 APNs 推送凭证，为 Android 配置 FCM v1 凭证。在 EAS development 环境配置 `EXPO_PUBLIC_API_URL`，并将 Android 项目的 `google-services.json` 上传为 `GOOGLE_SERVICES_JSON` 文件变量。Expo 配置会读取该变量作为 `googleServicesFile`。
3. 在 `apps/mobile` 运行 `bunx eas-cli build --profile development --platform ios` 或 `bunx eas-cli build --profile development --platform android`，将开发构建安装到真机。
4. 运行 `bunx turbo run dev --filter=@kipivo/mobile`，在真机打开开发服务器。

如果 Expo 项目启用了推送访问令牌校验，在 API 部署环境设置 `EXPO_ACCESS_TOKEN`。

## OTA 更新

先安装一次包含 `expo-updates` 的新原生构建。App 冷启动时自动检查更新，同时从缓存或内置 bundle 启动。后台下载完成后，下一次冷启动会加载匹配的更新，离线也能启动 App。

| EAS 构建配置  | 更新渠道      | 用途                    |
| ------------- | ------------- | ----------------------- |
| `development` | `development` | 使用 Metro 的开发客户端 |
| `preview`     | `preview`     | 内部分发和 OTA 真机验收 |
| `production`  | `production`  | 应用商店构建            |

GitHub Actions 打包的 Android APK 也使用 `production` 渠道，该渠道由 `app.json` 的请求头写入。EAS Build 使用构建配置指定的渠道。在 EAS 的 `preview` 和 `production` 环境分别配置对应的 `EXPO_PUBLIC_API_URL`，发布 OTA 时使用同一环境。

推送 `mobile-v*` 标签或手动运行 Android 发布工作流会发布 `arm64-v8a` APK。`main` 上的 Android 原生配置变更会预热 Gradle 缓存，供标签构建复用。

1. 在仓库根目录运行 `bun install --frozen-lockfile` 和 `bunx turbo run compile --filter=@kipivo/i18n`。从 `apps/mobile` 运行 `bunx eas-cli build --profile preview --platform all`，并安装构建。
2. JS、TS 和 UI 变更通过 `bunx eas-cli update --channel preview --environment preview --message "Describe the update"` 发布。联网启动预览构建，等待更新下载，再完全退出并重开。确认改动已生效，随后离线重启验证缓存启动。
3. 首次开启生产 OTA 时，先通过 `bunx eas-cli build --profile production --platform all` 或 Android 发布工作流分发新安装包。之后用 `bunx eas-cli update --channel production --environment production --message "Describe the update"` 发布兼容的更新。仅更新单个平台时附加 `--platform android` 或 `--platform ios`。

`fingerprint` 策略在构建和发布时分别计算平台指纹。原生模块、原生配置或审批委托源码变化后，先为新指纹构建安装包。发布时使用与目标构建一致的 `EXPO_PUBLIC_API_URL`。如 Android 构建使用了 Firebase 配置，在发布机器上将 `GOOGLE_SERVICES_JSON` 指向同一份文件，EAS Build 的 secret 文件变量仅在云端构建可读。发布前可用 `bunx --no-install expo-updates runtimeversion:resolve --platform android --workflow managed` 查看本地指纹，与目标构建记录的 runtime version 核对（iOS 将平台改为 `ios`）。

## 真机验收

1. 在移动端用邮箱密码登录并在浏览器确认连接。回到 App 后确认项目和已绑定的在线 runner 可见。点击「启用运行通知」，同意系统通知权限。
2. 在手机端新建 Bot，选定一个绑定了 Runner 的默认项目和执行器。在新建表单选定首选本机 Runner。只有一个在线本机 Runner 时，确认表单预选它，并可切回「自动选择」。派发一次会产生文件变更的 Run。再把首选 Runner 下线，验证第二次派发会排队并在重连后接单。
3. 分别在应用前台、后台和完全退出后触发待审批通知。点按通知，确认普通 Run 打开对应详情，Bot 审批打开对应会话和审批卡片。
4. 检查 Run 摘要、自动检查结果和文件 Diff。批准后确认最终状态为已合并。用截断 Diff 再验证一次，确认批准前出现二次确认。
5. 再派发一次并带反馈打回，确认应用打开子 Run。触发一个失败 Run，验证失败通知也打开正确的详情页。

本地自动验收使用 `bunx turbo run typecheck --filter=@kipivo/mobile`、在 `apps/mobile` 中运行 `bunx expo-doctor`，以及根目录的 `bun run check`。
