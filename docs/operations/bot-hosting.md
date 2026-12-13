# 在 Linux 服务器常驻运行 Bot

在自己的服务器运行 Core、SQLite、Rust Runner 和可选的加密中继发布进程。客户端可以离线，定时计划由服务器继续执行。若只需把单条命令交给云端，请阅读[远程容器说明](bot-sandbox.md)。

## 部署前检查

用独立的非 root Linux 用户运行。`doctor` 不安装服务或登录。它会在临时目录启动一次已有的本机构建 Runner 进行握手，然后退出并删除临时目录。请仅在可信的源码目录中运行。

```sh
export KIPIVO_STATE_DIR="$HOME/.kipivo-host"
node tools/hosting/bot-host.mjs doctor --login --linger
# 仅部署已为目标架构准备的构建产物时，跳过编译工具链检查
node tools/hosting/bot-host.mjs doctor --skip-build --json
```

检查输出包含 `ok`、`warning` 或 `error` 和处理建议。存在错误时退出码为 1。新机尚未登录时，可用 `doctor --login` 表示计划登录。实际部署会在登录后重新核对账号。`--skip-build` 要求 CLI 可加载 daemon 依赖且 Linux Runner 握手成功。源码构建还需仓库 `package.json` 锁定版本的 pnpm、Cargo 和 Rust 编译器。

| 检查                | 如何处理                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node 与 SQLite      | 安装 Node.js 24，确认 `node -v` 并重跑检查，内置 SQLite 需支持 FTS5                                                                                           |
| Git、用户会话与沙箱 | Debian 可由管理员执行 `sudo apt-get install git dbus-user-session bubblewrap build-essential`，随后重新登录；不能使用非特权命名空间时配置容器                 |
| systemd 与常驻      | `systemctl --user show -p Version` 应可用。由管理员执行 `sudo loginctl enable-linger "$USER"`，再用 `loginctl show-user "$USER" -p Linger` 核对               |
| cgroup v2           | 确认 `/sys/fs/cgroup` 挂载。若缺少 cpu、memory、pids，请管理员检查 `systemctl show "user@$(id -u).service" -p DelegateControllers` 并为用户服务委派相应控制器 |
| 磁盘与内存          | 使用 `df -h` 和 `free -h` 核对。诊断对预构建安装建议至少 512 MiB 可用磁盘，源码构建建议至少 2 GiB，实际用量取决于依赖和构建缓存                               |
| 账号与模型          | 核对当前登录和服务账号。`auth.json` 与 `secrets.vault.json` 必须由当前用户独占读取。通过主机本人的设置配置模型密钥，避免复制其他设备的凭据                    |

## 部署

在 VPS 上使用独立、非 root 的 Linux 用户。在长期保留的源码目录中运行下列命令。准备 Node.js 24、pnpm、Rust、Git、用户级 systemd 和 cgroup v2 资源控制器。使用本机沙箱时还需安装 bubblewrap 并允许非特权用户命名空间。需要更严格隔离时可选用[容器](bot-sandbox.md)。

```sh
export KIPIVO_STATE_DIR="$HOME/.kipivo-host"
node tools/hosting/bot-host.mjs deploy --login --linger \
  --cpu 200 --memory 2048 --tasks 256 --concurrency 2
```

脚本安装锁定依赖、构建 CLI 及 Rust Runner、启动无浏览器登录、保存用户级服务并等待 Core 就绪。已有有效 CLI 登录可省略 --login。已有构建产物可使用 --skip-build。仅预览服务配置时使用 deploy --dry-run，不写文件也不启动进程。

- 无图形界面的登录需在客户端通过 SSH 转发回调端口，见[跨设备操作指南](bot-host.md)。会话过期或切换账号会停止主机。重新登录原账号后执行 start。不同账号请使用不同的状态根目录。
- --linger 请求操作系统在此 Linux 用户退出会话后保持用户服务运行，可能需要管理员授权。系统已启用时可以省略。切勿使用 root 启动应用。
- --cpu 以单核的百分比为单位，--memory 单位为 MiB，--tasks 限制服务组的进程和线程数。--concurrency 限制 Rust Runner 并发，只能降低守护进程的并发上限。外部 Docker 引擎的资源消耗由容器自身配额约束。请用 status 和系统的 cgroup 信息核实实际生效情况。
- 默认只提供本机 Unix 套接字。服务不监听公开端口。源码和工具链路径在服务运行期间必须有效。改动配额后重新执行 deploy，服务重启会中断正在运行的任务。

## 部署后验收

```sh
node tools/hosting/bot-host.mjs verify
node tools/hosting/bot-host.mjs verify --require-model --json
node apps/cli/dist/index.js status --json
```

`verify` 检查用户服务是否启用且运行，心跳是否来自当前服务主进程，是否在 10 秒内更新。它读取实际 cgroup 下的 `cpu.max`、`memory.max`、`pids.max` 与配置对比，在服务进程组内确认 Core PID，并通过权限受限的本机 Unix 套接字核对 Core 和 Runner 连接。已配置中继时，还要求链路处于 `published` 状态。刚启动或重启后可等待数秒再执行。

未配置模型密钥默认为警告。`--require-model` 将其视为错误。部署前仅检查已配置的本地 vault，验收时读取运行服务报告的密钥可用状态。两者都不向模型发请求，无法验证余额、密钥有效性或服务商网络可达性。输出不含凭据。服务缺失、账号过期或权限配置有误时，不会为了验收自动重启或变更服务。

## 管理和授权

```sh
node tools/hosting/bot-host.mjs status
node tools/hosting/bot-host.mjs identity
node apps/cli/dist/index.js bot create --name Guide
```

在客户端登录同一 Kipivo 账号并执行 kipivo host identity --json。通过可信渠道核对两端的设备 ID、公钥和指纹。将要发布的 Bot 的 workspaceId、客户端设备 ID 和完整公钥填入对应变量。

```sh
node tools/hosting/bot-host.mjs publish --workspace "$W" \
  --peer-id "$PEER_ID" --peer-pubkey "$PEER_KEY" --confirm
node tools/hosting/bot-host.mjs status
```

发布仅授权一个工作区和一个固定设备。等待 link 显示 published。主机通过出站连接访问中继，使用 Noise IK 端到端加密。默认可读历史、提问并消耗主机模型额度。按需追加 --allow-source、--allow-run、--allow-approval，分别允许检索文件、发起任务和逐次响应审批。重新发布会替换当前授权。请勿分享本机的私钥、会话或模型密钥。

在客户端用主机 identity 返回的 relayUrl、deviceId 和 publicKey 访问。可通过相同的三个主机参数执行[远程问答、运行和审批](bot-host.md)。

```sh
kipivo bot list --workspace "$W" \
  --host "$RELAY" --host-id "$HOST_ID" --host-pubkey "$HOST_KEY"
```

主机管理员通过受信任的服务器会话使用下列命令。中继不提供远程 Shell 或服务管理权限。

```sh
node tools/hosting/bot-host.mjs unpublish
node tools/hosting/bot-host.mjs stop
node tools/hosting/bot-host.mjs start
node tools/hosting/bot-host.mjs restart
```

unpublish 撤销访问，不重启 Core，已开始的任务需要单独处理。stop 停止并禁用服务，保留配置、授权和数据。start 重新启用。status 中 stale 为 true 表示状态快照过期，应核查用户服务状态。中继断开后监督进程会重试；如出现持续重连，请核对账号、设备和工作区授权。撤销设备后重新授权前需要重新核对身份。

## 本机验证

```sh
node --test tools/hosting/bot-host.test.mjs
cargo test --test bot hosting_limit
```

测试使用临时账号目录和模拟 CLI 子进程，覆盖配额文件、密钥权限、未登录预检、固定账号、撤销设备和退出流程。不会向真实服务器部署或更改本机 systemd 配置。
