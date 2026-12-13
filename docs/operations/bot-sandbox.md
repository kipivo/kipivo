# Bot 执行环境

在 Bot 的设置中选择执行环境。Core 为每个任务记录环境和唯一的可写目标，Runner 重启后沿用同一授权。只读目录可以参与问答检索，不能作为任务目标。工作区中其他目录不会挂载到命令进程中。普通目录直接接收已批准的修改，建议先备份。Git 项目的修改留在独立工作树中，审查和合并流程仍然适用。

## 选择环境

| 环境                 | 前提                                                                                    | Shell 的工作目录                                           |
| -------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 本机 `local`         | macOS 有 `/usr/bin/sandbox-exec`，或 Linux 有 `/usr/bin/bwrap` 且允许非特权用户命名空间 | 临时快照。只开放必要的系统工具和库。Linux 使用独立命名空间 |
| 本机容器 `container` | 本机 Docker CLI、Unix 套接字上下文和已安装的镜像                                        | 本机临时容器的 `/work`                                     |
| 远程容器 `remote`    | 主机已配置受信任的 Docker SSH 端点，远端已安装镜像                                      | 远程临时容器的 `/work`                                     |

三种模式都禁止 Shell 访问外部网络。Shell 和检查命令通过标准输入交给 `/bin/sh`。不会把主机模型密钥注入命令环境。缺少隔离能力、镜像或远程配置时任务会失败，不会切换到未隔离的 Shell。原生文件工具、Git 工作树管理和合并仍在主机上执行。请只关联可信的本地仓库，并检查仓库 Git 配置及过滤器。

macOS 桌面应用的本机沙箱可直接使用应用内置的 Node 运行 `node --test`。只开放该可执行文件和快照路径所需的目录元数据。独立 CLI 的本机沙箱仍只使用系统工具。需要额外工具链时请选用预先准备好的容器。

## 配置容器

默认镜像为 `node:24-slim`。执行任务时 Runner 不自动下载镜像。主机管理员可以在启动 Core 之前设置以下变量。生产环境建议固定可信镜像摘要。镜像需要提供 `/bin/sh`、`/bin/sleep` 和 `/bin/tar`。

```sh
export KIPIVO_BOT_IMAGE=node:24-slim
# 仅远程执行需要这一项
export KIPIVO_BOT_REMOTE_HOST=ssh://runner@trusted-host
```

远程模式需要主机事先完成 SSH 主机指纹验证和非交互式认证。使用独立的受控 Docker 主机，限制 SSH 账户权限。将执行环境切换至远程意味着 **每次 Shell 或检查都会把筛选后的整个目标快照和命令交给该主机**。远端管理员可以读取这些文件。文件名筛选无法识别源码中嵌入的凭据，涉及敏感资料时请使用本机模式。发起任务的本机 Core 和 Runner 需保持在线。

每条命令使用独立容器，禁用 Docker 日志、网络和额外 Linux capabilities，并限制为 1 CPU、512 MiB 内存和 128 个进程。容器以 UID 65534 运行，根文件系统只读。Runner 使用归档流传输快照，工作目录 `/work` 和临时目录 `/tmp` 分别使用 128 MiB 和 32 MiB 的内存文件系统。Runner 在结束或取消后尝试销毁容器。宿主机异常退出或 SSH 失联时，容器内的超时器会限制命令时长，但已停止的容器可能残留。管理员可在对应 Docker 主机上用以下命令检查，核对所属任务后再清理。

```sh
docker ps -a --filter label=io.kipivo.bot-sandbox=true
```

## 在发送项目之前检查

在主机上使用登录后的 `kipivo bot sandbox`。也可以在同一主机直接用 `kipivod sandbox`，无需启动 Core。两者都读取**当前终端**的环境和 Docker 配置，使用与任务相同的 Runner 检查逻辑。请让常驻服务使用相同的镜像、SSH 配置、Runner 二进制和环境变量，修改后重新启动服务。预检不会配置账号或替用户接受 SSH 主机指纹。

```sh
kipivo bot sandbox preview --root "$PROJECT"
kipivo bot sandbox preview --root "$PROJECT" --paths
kipivo bot sandbox check local
kipivo bot sandbox check remote
kipivo bot sandbox probe remote
```

- `preview` 只在本机读取指定目录，使用任务实际的快照过滤与限额，默认返回文件数、目录数和字节数。加 `--paths` 显示会发送的相对路径，包括目录，不显示文件内容。它不会连接 Docker 或 SSH。请保护输出中的路径信息。Git 应预览实际工作树，直接预览仓库会包含当前磁盘上符合条件的未提交文件。此次预览不锁定后续发送内容，每次执行前 Runner 都会重新采集快照。
- `check` 检查本机隔离能力，或检查 Docker 端点连接及已安装镜像的系统、架构和镜像 ID。容器要求 Linux 镜像，不支持声明额外数据卷。返回的资源限制为 Runner 的配置值。每次创建容器前再次检查镜像，并按检查出的镜像 ID 创建。
- `probe` 还会用临时测试文件运行一次实际沙箱，检查传入、过滤和回写。容器探测还检查用户身份、工作目录、网络接口等。不会传入项目、用户命令或模型密钥。若失败，检查 SSH 认证、Docker 权限、镜像工具和资源限制。本机容器可将 `remote` 替换为 `container`。

### 在已有 Docker 主机上准备镜像

```sh
export KIPIVO_BOT_REMOTE_HOST=ssh://runner@trusted-host
export KIPIVO_BOT_IMAGE=node:24-slim
kipivo bot sandbox prepare remote --confirm
```

仅在显式确认后，`prepare` 才会尝试为目标 Docker 主机安装缺少的镜像，然后执行上述探测。它不会安装 Docker、配置 SSH、替换已有镜像或部署 Core。拉取仅支持匿名访问，私有镜像请由管理员事先安装。输出 `pulled` 表示是否拉取，`probe` 表示探测通过，`projectUploaded` 固定为 `false`。拉取的镜像由管理员维护，不会随容器销毁。正式使用推荐将 `KIPIVO_BOT_IMAGE` 配置成带仓库摘要的不可变引用。

## 文件和执行限制

- 文件工具和快照排除隐藏路径、Git 元数据、常见密钥及凭据文件名、`node_modules` 和 `target`。不会跟随软链接，也不会打开多重硬链接或设备文件。文件工具单次读取上限为 4 MiB。
- 快照最多 20,000 个普通文件和目录，合计 64 MiB，目录深度最多 64 层。使用相对路径。无法通过 Shell 访问原始项目的绝对路径。容器镜像需事先包含所需运行时。
- Shell 成功退出后，Runner 校验目标内容是否被其他进程更改，再逐个写回新增、修改和删除的普通文件。生成排除项、链接或发生文件与目录类型冲突会使回写失败。单文件使用原子替换，多文件写入不构成事务。避免在任务执行过程中并发修改目标目录。
- 超时、取消或命令失败时放弃本次命令的快照。已经完成的其他操作会保留。默认超时 120 秒，最长 600 秒。标准输出和错误输出各保留前 256 KiB。本机模式没有容器的 CPU 和内存配额。
- Bot 任务无法打开交互式 PTY。要查看和批准操作，请使用[主机操作指南](bot-host.md)中的审批流程。

## 可选容器测试

在已准备好镜像的开发机上运行以下测试。第二条命令使用只对测试子进程生效的临时 SSH 替身，将 Docker 的远端连接请求转发到本机 Unix 套接字，并模拟连接中断。该测试不访问外部主机，真实 SSH 身份验证和 VPS 连通性仍需独立验证。

```sh
cargo test --bin kipivod local_docker_only_updates_selected_tree -- --ignored
cargo test --test bot remote_docker_over_loopback -- --ignored
```

要验收真实 SSH，请准备专用 Docker 主机和预装镜像，先完成 SSH 主机指纹验证和非交互认证。以下用例只向指定主机发送临时测试文件和固定命令，验证真实 Runner 的读写、失败回滚和隔离，并在 cgroup v2 上核对 CPU、内存和进程配额。连接使用 Docker CLI 的 SSH 配置，可用 SSH 主机别名。测试不自动拉取镜像，不改变系统 SSH 配置。测试变量与正式配置分开，普通 `cargo test` 不运行此用例。

```sh
KIPIVO_TEST_BOT_REMOTE_HOST=ssh://runner@test-host \
  cargo test --test bot remote_docker_over_ssh -- --ignored
```
