// Sparse binary term vectors augmented with shared Chinese/English concept
// coordinates. No remote embedding request or model files are needed.
const concepts = [
  "auth authenticate authentication login signin oauth sso 登录 登陆 认证 身份验证 鉴权",
  "signup register registration onboarding 注册 开户",
  "logout signout revoke 注销 退出登录 撤销",
  "session jwt cookie token sessions 会话 令牌",
  "password passphrase credential credentials 密码 口令 凭据",
  "permission permissions authorization policy access rbac 权限 许可 授权 访问控制",
  "approval approve review consent 审批 批准 审核 确认",
  "encrypt encryption cipher decrypt cryptography 密文 加密 解密",
  "secret secrets redact redaction mask 敏感 脱敏 密钥",
  "quota budget throttling ratelimit 限流 预算 配额",
  "database storage persistence sqlite postgres postgresql mysql db sql 数据库 存储 持久化 落盘",
  "schema migration migrate 表结构 迁移",
  "backup restore snapshot recovery 备份 恢复 快照",
  "cache caching redis memoize 缓存",
  "search retrieval lookup query index 索引 搜索 查询 检索",
  "embedding vector semantic 语义 向量",
  "schedule scheduling scheduled scheduler timer cron interval 定时 调度 周期",
  "notification notifications alert reminder notify 通知 告警 提醒",
  "event webhook listener hook trigger 事件 监听 触发",
  "automation workflow automations 自动化 工作流",
  "queue queued dequeue enqueue jobs worker 队列 排队",
  "retry retries backoff 重试 退避",
  "timeout deadline 超时 截止",
  "failure failed error errors exception panic crash 故障 失败 错误 异常 崩溃",
  "logging logs log trace tracing observability 日志 追踪 可观测",
  "debug troubleshoot diagnostics 排查 调试 诊断",
  "speed performance latency slow optimize optimization 性能 延迟 优化 加速",
  "parallel concurrency concurrent threads 并行 并发 线程",
  "async promise await 异步",
  "test tests testing spec assertion unittest 测试 断言 用例",
  "build compile compilation bundle packaging 编译 构建 打包",
  "publish deploy deployment release rollout 部署 发布 上线",
  "dependency dependencies package packages 依赖 软件包",
  "container containers docker kubernetes sandbox isolation 容器 隔离 沙箱",
  "cloud remote server hosting selfhosted 云端 远程 服务器 托管",
  "config configuration settings preferences 配置 设置 偏好",
  "install installation setup 安装 初始化",
  "i18n translation localization locale internationalization language 翻译 语言 本地化 国际化 多语言",
  "ui frontend component components interface widget layout 界面 组件 布局 前端",
  "theme styling colors css style 主题 样式 配色",
  "request response endpoint http route api 请求 响应 接口 路由",
  "network connection socket websocket 网络 连接 通信",
  "browser webview chromium chrome 浏览器 网页",
  "screenshot capture 截图 截屏",
  "email mail smtp 邮箱 邮件",
  "payment billing checkout invoice 支付 账单 付款 发票",
  "price pricing fee cost 价格 费用 成本 定价",
  "customer client user account profile 客户 用户 账号 账户",
  "upload download transfer 上传 下载 传输",
  "file files filesystem directory folder 文件 目录",
  "git repository repo commit branch 仓库 分支 提交",
  "workspace project 工作区 项目",
  "docs documentation readme guide tutorial manual 文档 教程 指南 手册",
  "decision rationale choice architecture tradeoff adr 决策 原因 取舍 架构",
  "lesson lessons experience retrospective 经验 教训 复盘",
  "memory memories recall 记忆 回忆",
  "agent assistant bot agents 智能体 助手 机器人",
  "chat message conversation 对话 消息 聊天",
  "model llm inference provider 模型 推理",
  "image photo picture 图片 图像 照片",
  "audio voice speech 音频 语音",
].map((group) => group.split(" "));

type Vector = Map<string, number>;
const width = 12;

// Each binary dimension is identified by 96 bits of SHA-256. Concept IDs
// occupy a separate namespace and occur once, regardless of repetition.
export function encodeVector(value: string, tokens: string[]) {
  const words = value
    .normalize("NFKC")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  const english = new Set(words.match(/[a-z0-9]+/g));
  const matches = concepts.map((terms) =>
    Number(terms.some((term) => (/^[a-z]/.test(term) ? english.has(term) : words.includes(term)))),
  );
  return Buffer.concat([Buffer.from(matches), Buffer.from(tokens.join(""), "hex")]);
}

function decode(bytes: Uint8Array) {
  const vector: Vector = new Map();
  for (let i = 0; i < concepts.length; i++) if (bytes[i]) vector.set("c" + i, 3);
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = concepts.length; i + width <= bytes.length; i += width)
    vector.set(buffer.toString("hex", i, i + width), 1);
  return vector;
}
function normalize(vector: Vector) {
  let size = 0;
  for (const weight of vector.values()) size += weight ** 2;
  const length = Math.sqrt(size);
  for (const [term, weight] of vector) vector.set(term, weight / length);
  return vector;
}
function cosine(query: Vector, vector: Vector) {
  let score = 0;
  for (const [term, weight] of query) score += weight * (vector.get(term) ?? 0);
  return score;
}

// Rocchio feedback learns project-specific vocabulary from the strongest
// local matches. Discard ubiquitous coordinates and weak incidental overlap.
export function semanticRank<T extends { vector: Uint8Array }>(encoded: Uint8Array, rows: T[]) {
  const query = normalize(decode(encoded));
  if (!query.size) return [];
  const counts = new Map<string, number>();
  const ranked = rows
    .map((row) => {
      const vector = normalize(decode(row.vector));
      for (const term of vector.keys()) counts.set(term, (counts.get(term) ?? 0) + 1);
      return { row, vector, score: cosine(query, vector) };
    })
    .sort((a, b) => b.score - a.score);
  const seeds = ranked.slice(0, 4).filter((item) => item.score >= 0.18);
  const expanded = new Map(query);
  for (const { vector } of seeds) {
    for (const [term, weight] of vector) {
      const frequency = counts.get(term)!;
      if (frequency < 2 || frequency > rows.length / 2 || query.has(term)) continue;
      expanded.set(term, (expanded.get(term) ?? 0) + (0.45 * weight) / seeds.length);
    }
  }
  normalize(expanded);
  return ranked
    .map(({ row, vector, score }) => ({ row, direct: score, score: cosine(expanded, vector) }))
    .filter(({ score, direct }) => score >= (direct > 0 ? 0.04 : 0.09))
    .sort((a, b) => b.score - a.score)
    .map(({ row }) => row);
}
