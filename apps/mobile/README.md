# Kipivo Mobile

Expo SDK 58 使用 Expo Router、React Native 和 iOS SwiftUI 控件。点击「登录」后，App 在系统浏览器打开 `/mobile-sign-in`。Web、Desktop 和 Mobile 共用邮箱密码登录，实例启用 GitHub OAuth 后也可选择 GitHub。确认连接后，`kipivo-mobile://auth/callback` 只回传一次性 PKCE code 和 state。App 校验 state 并兑换 Bearer 会话，再按控制面 origin 存入 SecureStore。升级旧版移动端后需重新登录。移动端通过 `@kipivo/client` 发送带签名的 Bearer 凭证，使用 `expo/fetch` 读取 SSE 流，在回到前台时刷新活跃查询。

## 开发构建

从仓库根目录运行 `bun install`。在 `apps/mobile` 配置 `EXPO_PUBLIC_API_URL`，值是手机能访问的 Web 与 API 共用的 HTTPS origin。实例管理员可用 `KIPIVO_ALLOW_SIGNUP=0` 或 `false` 关闭邮箱注册，或用 `KIPIVO_ALLOWED_EMAILS` 设置逗号分隔、不区分大小写的注册白名单。启动 API 前运行 `bun run db:migrate`。

1. 在 `apps/mobile` 运行 `npx eas-cli init`，把应用关联到团队的 Expo 项目。
2. 在 Expo 项目里为 iOS 配置 APNs 推送凭证，为 Android 配置 FCM v1 凭证。在 EAS development 环境配置 `EXPO_PUBLIC_API_URL`，并将 Android 项目的 `google-services.json` 上传为 `GOOGLE_SERVICES_JSON` 文件变量。Expo 配置会读取该变量作为 `googleServicesFile`。
3. 在 `apps/mobile` 运行 `npx eas-cli build --profile development --platform ios` 或 `npx eas-cli build --profile development --platform android`，将开发构建安装到真机。
4. 运行 `bunx turbo run dev --filter=@kipivo/mobile`，在真机打开开发服务器。

如果 Expo 项目启用了推送访问令牌校验，在 API 部署环境设置 `EXPO_ACCESS_TOKEN`。

## 真机验收

1. 在移动端用邮箱密码登录并在浏览器确认连接。回到 App 后确认项目和已绑定的在线 runner 可见。点击「启用运行通知」，同意系统通知权限。
2. 在手机端新建 Bot，选定一个绑定了 Runner 的默认项目和执行器。在新建表单选定首选本机 Runner。只有一个在线本机 Runner 时，确认表单预选它，并可切回「自动选择」。派发一次会产生文件变更的 Run。再把首选 Runner 下线，验证第二次派发会排队并在重连后接单。
3. 分别在应用前台、后台和完全退出后触发待审批通知。点按通知，确认普通 Run 打开对应详情，Bot 审批打开对应会话和审批卡片。
4. 检查 Run 摘要、自动检查结果和文件 Diff。批准后确认最终状态为已合并。用截断 Diff 再验证一次，确认批准前出现二次确认。
5. 再派发一次并带反馈打回，确认应用打开子 Run。触发一个失败 Run，验证失败通知也打开正确的详情页。

本地自动验收使用 `bunx turbo run typecheck --filter=@kipivo/mobile`、在 `apps/mobile` 中运行 `npx expo-doctor`，以及根目录的 `bun run check`。
