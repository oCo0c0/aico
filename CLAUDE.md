# Aico (adw)

> AI 驱动的开发工作台 -- 集成需求管理、编码、测试，支持 Claude Agent SDK / Codex SDK / MCP 协议。

## 项目愿景

将 AI Agent（Claude / Codex）深度嵌入软件开发的完整工作流：从需求拉取、开发计划生成、代码执行到测试验证，实现端到端的 AI 辅助开发闭环。前端提供可视化操作界面，后端通过 Bridge 进程与 AI CLI 通信，WebSocket 实时推送执行状态。

## 架构总览

- **pnpm workspace monorepo**，`src/` 下按职责分为 `client`、`server`、`cli`、`bridge` 四个顶层模块。
- **前后端分离**：React SPA (Vite) + Express REST API + WebSocket 实时推送。
- **AI 通信层**：`bridge/claude-bridge.mjs` 作为独立子进程，封装 `@anthropic-ai/claude-agent-sdk`，通过 stdin/stdout JSON 行协议与主进程通信。
- **CLI Provider 抽象**：`cli-providers/` 定义统一接口，支持 Claude Code、OpenAI Codex、Pi 三种后端，由 `CLIRunnerService` (Facade) 代理。Claude/Codex 走 SDK 内嵌；Pi 走 RPC 子进程 harness（`pi --mode rpc`，process-per-run，见 `src/server/services/cli-providers/pi-rpc-process.ts` 与计划文档 `docs/plans/2026-07-22-pi-harness-refactor.md`）。
- **平台层**：`src/server/platform/`（引擎无关内核：工具分类/注册表 + MCP 聚合网关），对 Claude 以 HTTP MCP 暴露（`/api/mcp`），对 pi 以 REST 面暴露（`/api/platform`，由 `resources/pi-extensions/adw-platform.ts` 在 pi 子进程内消费）。
- **数据持久化**：文件系统 JSON 存储，位于 `~/.aico/` 目录下（需求、计划、执行、测试、配置、记忆等）。
- **实时通信**：WebSocket `/ws` 端点 + 服务端 EventBus，广播执行进度、测试输出、Agent 状态等事件。

## 模块结构图

```mermaid
graph TD
    ROOT["(根) Aico"] --> CLIENT["src/client"]
    ROOT --> SERVER["src/server"]
    ROOT --> CLI["src/cli"]
    ROOT --> BRIDGE["src/bridge"]
    ROOT --> ELECTRON["src/electron"]
    ROOT --> SKILLS["skills/"]
    ROOT --> TEMPLATES["templates/"]

    SERVER --> ROUTES["routes"]
    SERVER --> SERVICES["services"]
    SERVER --> MIDDLEWARE["middleware"]
    SERVER --> UTILS["utils"]

    SERVICES --> CLI_PROVIDERS["cli-providers"]
    SERVICES --> TEST_PROVIDERS["test-providers"]
    SERVICES --> MEMORY["memory"]

    click CLIENT "./src/client/CLAUDE.md" "查看 client 模块文档"
    click SERVER "./src/server/CLAUDE.md" "查看 server 模块文档"
    click CLI "./src/cli/CLAUDE.md" "查看 cli 模块文档"
    click BRIDGE "./src/bridge/CLAUDE.md" "查看 bridge 模块文档"
    click ELECTRON "./src/electron/CLAUDE.md" "查看 electron 模块文档"
```

## 模块索引

| 模块 | 路径 | 职责 | 语言 |
|------|------|------|------|
| **client** | `src/client/` | React SPA 前端，页面、组件、状态管理、API 封装 | TSX/TS |
| **server** | `src/server/` | Express 后端，路由、服务层、中间件、工具库 | TS |
| **cli** | `src/cli/` | CLI 入口，端口查找、横幅打印、服务启动 | TS |
| **bridge** | `src/bridge/` | Claude Agent SDK 桥接子进程，stdin/stdout JSON 协议 | MJS |
| **electron** | `src/electron/` | 桌面版 Electron 壳：主进程、服务端子进程引导、GUI PATH 修复 | TS |
| **skills** | `skills/` | 内置 AI 技能模板（SKILL.md），供 Claude 调用 | Markdown |
| **templates** | `templates/` | Excel 模板（任务拆分工时评估） | xlsx |

## 技术栈

| 类别 | 技术 |
|------|------|
| 前端框架 | React 18 + TypeScript |
| 构建工具 | Vite 8 (client) + tsc (server) |
| UI 样式 | Tailwind CSS 3 + Radix UI + Lucide Icons + Framer Motion |
| 状态管理 | Zustand |
| 路由 | React Router v7 |
| 国际化 | i18next + react-i18next |
| 后端框架 | Express 4 |
| 实时通信 | ws (WebSocket) |
| AI SDK | @anthropic-ai/claude-agent-sdk + @openai/codex-sdk |
| MCP | @modelcontextprotocol/sdk |
| 沙箱 | @daytona/sdk |
| 包管理 | pnpm 11 |
| 测试 | Vitest |
| Node 要求 | >= 18.0.0 |

## 运行与开发

```bash
# 安装依赖
pnpm install

# 开发模式（前端 Vite + 后端 tsx，端口 5173/3000）
pnpm dev

# 仅后端开发
pnpm dev:be

# 桌面版开发模式（Vite + tsx 后端 + Electron 壳）
pnpm dev:desktop

# 生产构建
pnpm build

# 桌面版打包（electron-builder，产物 release/）
pnpm dist:win | dist:mac | dist:linux

# 运行测试
pnpm test

# 启动 CLI（生产模式）
pnpm start   # 或 adw
```

**开发模式架构**：Vite 开发服务器 (5173) 代理 `/api/` 和 `/ws` 到后端 (3000)。

**生产模式**：Express 同时提供 API 和前端静态文件，SPA 回退到 `index.html`。

## API 路由总览

| 前缀 | 模块文件 | 主要功能 |
|------|----------|----------|
| `/api/requirements` | `routes/requirements.ts` | 需求 CRUD、agent 中介拉取/搜索（MCP 全量挂载给引擎，零源硬编码）、图片服务 |
| `/api/workspace` | `routes/workspace.ts` | 工作区管理、文件浏览、Git 操作（分支/合并/stash） |
| `/api/plan` | `routes/plan.ts` | 计划生成（AI）、多轮对话、技能队列、任务导出 xlsx |
| `/api/execution` | `routes/execution.ts` | 代码执行（AI）、暂停/中止/重试、自动触发测试 |
| `/api/tests` | `routes/tests.ts` | 测试运行（已有/AI 生成/AI E2E）、沙箱三阶段 |
| `/api/skills` | `routes/skills.ts` | AI 技能 CRUD（内置 + 外部合并） |
| `/api/mcp-servers` | `routes/mcp-servers.ts` | MCP 服务器配置管理 |
| `/api/pipelines` | `routes/pipelines.ts` | 工作流管线配置 |
| `/api/system` | `routes/system.ts` | 系统状态、CLI Provider 选择/检测、环境体检（env-check） |
| `/api/analytics` | `routes/analytics.ts` | 数据分析 |
| `/api/mineru` | `routes/mineru.ts` | MinerU 文档解析 |
| `/api/tasks` | `routes/projects.ts` | 多任务调度管理 |
| `/api/agent-execution` | `routes/agent-execution.ts` | Agent 自主执行（思考/工具调用解析） |
| `/api/model-providers` | `routes/model-providers.ts` | 自定义模型供应商记录（models.json v2：协议/模型元数据/定价）增删查、预设表、拉取模型列表（合并元数据种子） |
| `/api/prompts` | `routes/prompts.ts` | AI Prompt 优化 |
| `/api/wallpapers` | `routes/wallpapers.ts` | 壁纸库：上传（octet-stream）、媒体流（Range 206）、缩略图、隐藏/删除、设置持久化（`~/.aico/wallpapers/`） |

## WebSocket 事件

| 事件类型 | 方向 | 说明 |
|----------|------|------|
| `plan:progress` / `plan:complete` | S->C | 计划生成进度 |
| `execution:output` / `execution:complete` | S->C | 执行输出与完成 |
| `test:output` / `test:complete` / `test:phase_change` | S->C | 测试输出与阶段 |
| `agent-execution:*` | S->C | Agent 执行状态/思考/子任务 |
| `task:status_change` / `task:log` | S->C | 多任务状态变更 |
| `requirement:updated` | S->C | 需求更新通知 |
| `error` | S->C | 服务端错误 |

## 测试策略

- **测试框架**：Vitest，配置文件 `vitest.config.ts`
- **测试位置**：与服务文件同目录，命名为 `*.test.ts`
- **已有测试**（17 个）：
  - `cli-runner-service.test.ts` / `cli-providers/pi-provider.test.ts` / `cli-providers/pi-rpc-process.test.ts`
  - `mcp-config-service.test.ts` / `mcp-registry-service.test.ts` / `platform/mcp-gateway.test.ts`
  - `platform/tool-catalog.test.ts` / `platform/tool-registry.test.ts`
  - `requirement-agent-fetch.test.ts`（agent 中介需求拉取/搜索）
  - `workspace-service.test.ts` / `skills-service.test.ts` / `pipeline-service.test.ts`
  - `config-service.test.ts` / `test-executor-service.test.ts` / `hermes-system.test.ts`
  - `sandbox-service.test.ts` / `model-provider-store.test.ts`
- **测试缺失**：路由层、CLI Provider 实现（claude-provider/codex-provider）、bridge、前端组件/页面、agent-coordinator

## 编码规范

- TypeScript strict 模式
- 服务端编译目标 ES2022 + CommonJS
- 前端 JSX react-jsx + noEmit（仅类型检查）
- 模块后缀：`.js`（服务端）/ 无后缀（前端）
- 数据目录统一使用 `~/.aico/`（常量 `APP_DATA_DIR`）
- Bridge 通信协议：stdin/stdout 逐行 JSON，requestId 关联请求响应

## AI 使用指引

- 修改服务层逻辑时，注意 Facade 模式：`CLIRunnerService` 代理到 `CLIProvider` 实现
- 路由中的异步操作返回后需手动持久化和广播 WebSocket 事件
- `broadcast()` 内部会先经过 `eventBus.dispatch()`，服务端订阅者通过 `eventBus.onEvent()` 监听
- 配置读取统一使用 `ConfigService`，配置文件 `~/.aico/config.json`
- 持久化层使用文件 JSON 存储，各 Store Service 提供单例或构造实例
- CLI Provider 切换通过 `CLIRunnerService.switchProvider()` 运行时切换

## 变更记录 (Changelog)

| 日期 | 操作 | 说明 |
|------|------|------|
| 2026-12-24 | 修复 | **Agent 日志轮次块两处默认行为修正（v2.8.1 用户反馈：①执行过程不实时显示、和答复最后一起冒出来 ②切换/重新打开答复有了执行过程没了）**。用 SSR 探针（react-dom/server 渲染 LogViewer + 用户真实 728 行日志）定位而非推断：① 根因是新执行第一轮日志**没有 user 行**（初始任务不记为用户消息），「含 user/assistant 才算对话型」的自动判定在直播期间不成立 → 退回平铺模式没有「执行过程」块，直到终态写入 assistant 行才切成轮次模式；修复：LogViewer 新增 `turnLayout` prop，Agent 执行页**显式开启**，不再靠猜；② 根因是有答复的轮次默认收起，头部一行细字在用户眼里等于「没了」；修复：过程块**默认一律展开**（直播实时可见、重新打开直接可读），折叠只在手动点时发生（按轮次 / 工具栏全收）。SSR 探针四场景验证：首轮直播 1 头 1 展开 / 重新打开 21 轮全展开 + 9 答复 + 202 输出可见 / 直播中同 / 计划执行页平铺不受影响。验证：全量 587 用例、三端 tsc、vite build、ESLint 与基线持平 |
| 2026-12-24 | 发版 | **v2.8.1**（v2.8.0 修正版，仅 1 个提交）：Agent 执行日志看板重做——每轮「用户消息 → 执行过程（一个总折叠）→ 答复（常驻末尾）」，对齐 Claude Code 等 Agent 的消息流形态；修复 v2.8.0 的两个用户可见问题：「输出」「答复」重复块（解析器原位替换）与「切换/重新打开后输出不显示」（根因是 LogViewer 按 15 条分组、只展开最新组的设计在 Agent 日志上退化成 84 个单条组）。附带：服务端终态提升答复新增「最后动作是工具调用则不提升」守卫；transcript / 记忆提炼读取时跳过重复的答复标记行。**注意**：v2.8.0 的 tag 被重新打在了第一版修错的提交上（砍掉答复），该版本的日志看板不可用，建议用户直接升到本版。验证：全量 56 文件 587 用例、三端 tsc、vite build、ESLint 0 error/152 warning |
| 2026-12-24 | 修复 | **Agent 执行日志看板重做：执行过程一个总折叠、答复常驻末尾（用户两轮反馈：①「输出」「答复」两个一模一样的块 ②砍掉答复后「输出切换/重新打开就不显示」）**。**根因两层**：(a) 重复——`appendFinalAssistantLog` 终态把最后一段正文再写一条 `{type:'assistant'}`（最终答复的显式标记，跨引擎续接 transcript 依赖它），与紧邻其前的纯文本 output 行逐字相同；(b) 「不显示」是 LogViewer **既有**设计在 Agent 日志上的退化——「连续 output 每 15 条一组、只展开最新组」是给计划/执行页的连续长文本流做的，Agent 执行里输出与工具行交错，真实一条执行产生 **84 个单条输出组**，重新打开时 83 组收起、只剩末尾一句中间叙述；以前末尾总有一条不可折叠的「答复」撑着才没暴露。**第一版修反了**（砍答复留输出，且未验证重新打开路径），用户指出后重做。修复：① **解析器**（agent-log-parse）——assistant 行与紧邻前一条 output 内容相同时**原位替换**该 output（答复保留作总结、重复消失；换新引用驱动 memo；不移动下标，工具配对不受影响；超 16000 截断按前缀匹配）；② **LogViewer 轮次块**——对话型日志（含 user/assistant）按「用户消息 → 执行过程（**一个**总折叠，展开时输出/工具/思考按序平铺不再分组收起）→ 答复（常驻）」渲染，分段逻辑抽成纯函数 `utils/log-turns.ts`（11 用例）；过程块默认：有答复收起、无答复进行中展开/已结束收起（头部标注「模型未给出总结答复」），手动开合按轮次 key 记忆，工具栏「展开/收起过程」全开全收；非对话型（计划/执行页）走原平铺路径零改动；③ **服务端**——恢复两通道提升，新增 `toolSeq` 守卫：最后一段叙述之后还有工具调用（模型最后动作是 tool_use，pi 引擎 turn 在工具调用后结束的实测）则不提升，避免把中间叙述当答复；④ **回喂模型的读取方去重**——`buildTranscript` 与记忆提炼 `trimLogsForDistill` 跳过与前一行相同的 assistant 标记行（不双份挤占尾部预算）。测试：coordinator 反转为「提升 + 工具后不提升」、agent-log-parse 5 用例（含增量路径身份稳定）、transcript 2、distiller 1、log-turns 11；用用户真实执行记录（728 行/pi）跑分段验证 21 轮结构。顺带修复：`api.test.ts` 的 `mock.calls[0] as [string, RequestInit]` 强转报 TS2352（v2.8.0 发版验证漏跑 client tsc，仅测试文件，构建产物不受影响）。验证：全量 56 文件 587 用例、三端 tsc、vite build、ESLint 0 error/152 warning 与基线持平 |
| 2026-12-21 | 发版 | **v2.8.0**（安全加固 + 记忆闭环 + 引擎流式化，自 v2.7.4 起 3 个提交）：① **引擎与工具链**——openai-compat 引擎 SSE 流式化（默认开，429/5xx 指数退避重试）；平台工具白名单透传（input.mcpServers → ?servers=）；MCP 注册中心凭据落盘加密（headers 全量 + env 敏感键 enc:v1:，密钥 ~/.aico/.secret-key 与 ModelProviderStore 同源）；Skills 目录递归同步（references/scripts）+ frontmatter 元数据（allowedTools/model）；② **安全**——WebSocket 握手鉴权（noServer 模式显式校验 Origin 白名单 + **Origin.host==Host 同源放行** + apiKey 常量时间比较，根治 CSWSH：此前 Express 中间件完全拦不到 /ws upgrade）；CSRF 自定义头防护（/api 写接口强制 X-Aico-Client，前端 apiFetch 统一入口收口 27 处 fetch，引擎侧 pi 扩展/openai-compat/asClaudeMcpServers 同步带头）；③ **记忆闭环**——执行终态（execution:complete + agent-execution:complete）异步 light 模型提炼 ≤2 条情景记忆（信号闸门/契约宽容解析/词序保留指纹去重/每工作区≤50 条+2min 冷却），auto 记忆带 confidence/expiresAt(30天)/fingerprint；Top-K 相关度召回（中文 bigram 分词）替代全量注入。**升级注意**：绕过前端直调 /api 写接口的外部脚本需带 `X-Aico-Client: 1`；配置 auth.apiKey 后 SPA 的 WS 会 401（与 SPA REST 既有 401 语义一致）。**未合入**外部补丁的 runtimeEngine/google-gemini/openai-responses 半成品。验证：全量 55 文件 567 用例、三端 tsc、vite build、ESLint 0 error/152 warning 与基线持平；实机冒烟 WS Origin 8 项 / CSRF 5 项 / MinerU 真实解析全符合 |
| 2026-12-21 | 安全+新增 | **WebSocket 握手鉴权（CSWSH 根治）+ CSRF 自定义头防护 + 记忆「提炼→去重→限流→召回」闭环**（外部 AI 审查补丁经对抗性审查后部分合入、部分重做）：① **WS 握手鉴权**——`WebSocketServer({server,path})` 挂在 http.Server upgrade 事件上，Express 中间件完全拦不到，配置了 apiKey 时 /api 受保护而 /ws 裸奔、且无 Origin 校验（恶意网页可连本地 ws 窃听全部广播）。改 `noServer` 模式在 upgrade 中显式校验：Origin 白名单（复用 corsOrigin/isLoopbackOrigin，无 Origin 的 Electron/CLI 放行，**Origin.host == Host 的同源直接放行**——浏览器对 WS 握手总是带 Origin 即使同源，0.0.0.0 监听时从局域网 IP/自定义 hosts 访问 SPA 不走 loopback 白名单，缺同源判定会让该形态实时推送全断，上线前自检抓到的回归）→ apiKey（timingSafeEqual）→ handleUpgrade；非 /ws 路径自己销毁 socket（注册了 upgrade 监听者后 http.Server 不再走默认销毁，不销毁会悬挂——测试 afterEach 挂死抓到的真缺陷）；index.ts 的 apiKey 比较同步改常量时间。注意：前端两个 WS 连接点不带 apiKey，配置 apiKey 后 SPA WS 会 401——与 SPA REST 本就 401 的既有语义一致，非回归。新增 websocket.test.ts 7 用例（真实 http.Server + ws 客户端：Origin 403 / apiKey 401 / 带头放行 / 收广播 / 非 /ws 不返回 401-403），实机冒烟 evil.example 与 localhost.evil.com 前缀伪装均 403；② **CSRF 自定义头**——CORS 对跨站请求是「不带 CORS 头但请求照常到达」，JSON 写接口因 preflight 已免疫，但 multipart/octet-stream 等简单请求仍可到达。新增 `middleware/csrf-guard.ts`（`/api` 与 `/api/...` 精确前缀下非 GET/HEAD/OPTIONS 必须带 `X-Aico-Client`，否则 403 CSRF_REJECTED；`/apix`、`/api-docs` 等静态资源不受影响）；前端新增 `apiFetch` 统一入口（Headers 合并、不覆盖调用方显式值），api.ts 四方法 + pickFolder + 5 个文件 21 处散落 fetch 全部收口（sed 机械替换后逐个补 import）；服务端内部自调用方同步带头：pi 扩展 `platformHeaders`、openai-compat `platformHeaders`、`asClaudeMcpServers` 始终下发（claude 引擎经 SDK 打 POST /api/mcp）。新增 csrf-guard.test.ts 10 用例 + api.test.ts 5 用例；实机冒烟 5 项（缺头 403 / 带头放行 400 业务校验 / GET 200 / multipart 403 / 静态 404）全符合；③ **记忆闭环（补丁原版三处实质缺陷，重做）**——补丁只订阅 `execution:complete`（Agent 自主执行走 `agent-execution:complete`，根本覆盖不到）、且该事件 payload 无 summary/error 字段、原文 240 字直存无提炼无去重无限流。重做为 `memory-distiller.ts`（纯函数：信号闸门 `shouldDistill`——失败必提炼、成功需工具出错≥3 或含用户纠正信号、顺利成功不调模型；契约解析 `parseDistilledMemories` 宽容围栏/平衡片段/首解即停避免重复累加、置信度<0.6 丢弃、≤2 条；语义指纹 `memoryFingerprint` 保留词序的单元 bigram——纯集合会把「A 必须用 X 不能用 Y」与反向句误判重复；去重 `dedupeMemories`；限流 `isAutoNotesAllowed` 同工作区 auto ≤50 条 + 2min 冷却）。`MemoryService` 改 options 构造（`instanceof UserProfileStore` 判别旧位置参数，向后兼容），订阅两个终态事件，异步走 `scenario:'light'+reasoningEffort:'low'` 提炼（限流预检在前省钱、落盘前再校验防并发超限、同 executionId 去重、90s 超时、失败只打日志），auto 记忆带 fingerprint/confidence/expiresAt（30 天）。`MemoryNotesStore` 新增 `retrieveRelevant` Top-K 召回——**修补丁分词器缺陷**：`split(/[^a-z0-9\u4e00-\u9fa5_-]+/)` 对纯中文 prompt 整句成一个 token 永远 0 命中，改中文 bigram + 英文按词；manual 来源加权、auto 按置信度打折、过期不参与；`enrichPrompt` 传 queryPrompt、上限 500→1200。新增 memory-distiller.test.ts 29 用例 + memory-service.test.ts 14 用例。**未合入**：补丁的 `runtimeEngine`/`google-gemini`/`openai-responses` 是半成品（路由层 VALID_PROTOCOLS 仍硬编码三值写不进去、responses 协议被路由到 chat/completions 引擎、无 UI/路由写入 runtimeEngine），避免留类型谎言。验证：全量 55 文件 566 用例全过（500+66）、三端 tsc、ESLint 0 error/152 warning 与 HEAD 持平 |
| 2026-12-21 | 优化 | **外部 AI 补丁审查后合入（P0/P1 优化四项，含一处 TS 编译修复）**：① **openai-compat 引擎流式化**——chatCompletion 支持 SSE 流式（parseSseChatCompletion：content/reasoning_content 增量回调、tool_calls 按索引聚合、usage 汇总、[DONE]/CRLF/半包处理），默认 streaming:true（可经配置关），服务端忽略 stream 返回 JSON 时自动回落非流式；新增 429/5xx 指数退避重试（retry-after 优先，上限 2 次）；② **平台工具白名单透传**——extractAllowedMcpServers 从 input.mcpServers 解析网关 ?servers= 参数/直挂 key，loadPlatformTools 带 ?servers= 只枚举白名单上游（与平台 REST 面既有语义对齐），supportsRuntimeMcp 改 true；trimMessages 按 maxHistoryMessages 裁剪中间历史（保留 system+首条 user，避免截断 assistant(tool_calls)/tool 成对——注：runBridge 尚未下发该字段，现为防御性路径）；③ **MCP 凭据落盘加密**——mcp-servers.json 的 headers 全量、env 敏感键（KEY/TOKEN/SECRET/PASSWORD/AUTH/CREDENTIAL）enc:v1: 加密（密钥 ~/.aico/.secret-key，与 ModelProviderStore 同源同路径），load 解密/save 加密对称，旧明文兼容透传下次保存自动加密；update() 补远程 URL 校验（file: 等协议拒绝，与 add() 对齐）；④ **Skills 目录递归同步 + frontmatter 元数据**——syncBuiltinSkills 递归同步整个技能目录（references/scripts 等附带资源），extractDescription 复用 parseSkillFrontmatter（多行 description 块），技能目录/ExternalSkill 透出 allowedTools/model 元数据。审查修复：补丁原版 `block.text` 直接访问联合类型报 TS2339（image/audio/resource 成员无 text 属性），改 `'text' in block` 收窄后语义不变。验证：全量 50 文件 500 用例全过（498+2）、三端 tsc、ESLint 0 error/2 warning 均为存量 |
| 2026-12-18 | 修复 | **git 切分支假成功根治（用户报告：BranchSelector Stash & Switch / Discard & Switch 报错）**：根因是 `execGit` 对 exit code 0/**1** 都 resolve（为 git diff 的 exit-1 正常语义开的特例）——而 `git checkout` 失败（本地修改/untracked 挡路）、`git merge` 冲突、`git stash` 失败时 git 同样 exit 1，全部被吞成「假成功」：切分支报告成功但分支未切、merge 冲突现场丢失（gitPull 早已为此单独绕开 execGit，其余调用点一直没改）。修复：① execGit 新增 `allowExitOne` 选项（默认严格拒绝 exit 1，错误消息 stderr 优先、空时附 stdout 尾部 2000 字符——merge/stash pop 冲突的 CONFLICT 详情在 stdout）；gitDiff 四处 diff 调用点显式传 allowExitOne；② gitCheckout 错误解析重做：正则改匹配 `would be overwritten by (checkout|merge)`（原版只匹配 merge 文案，checkout 错误从未匹配到）+ 解析 untracked 挡路列表（`untracked working tree files would be overwritten`）→ 两类挡路都进 conflicts（untracked 场景也能弹冲突弹层而非笼统报错）；③ gitStash 加 `-u`（含 untracked）——「Stash 后切换」场景 untracked 挡路时只收 tracked 的 stash 解除不了阻挡；④ 顺带修复隐性缺陷：check-ref-format 非法分支名现在真正报「非法分支名」（此前 exit 1 被吞穿透到 checkout）。回归测试新增 6 用例（真实 git 场景：tracked/untracked 挡路失败返回 conflicts、Stash&Switch/Discard&Switch 全链路、merge 冲突解析、diff allowExitOne）。验证：全量 50 文件 498 用例全过（492+6）、三端 tsc、ESLint 0 error、运行中后端实测（假成功场景修复前后对照：checkout 现返回 success:false+conflicts，Stash&Switch 真切换分支且 untracked 入 stash 可 pop 恢复） |
| 2026-12-18 | 重构 | **模型配置模块 v3：仿 Orca（stablyai/orca）「供应商→模型」概念重做**（用户反馈“问题巨大一点都不好用”）：① **统一供应商卡列表**（重做 ModelProvidersPage）——buildSupplierCards 纯函数把三类实体（内置引擎 claude/codex、pi 供应商记录∪pi 原生检测、自定义端点）组装成用户视角的供应商卡：品牌瓦片+引擎徽标（经 Pi/Claude 引擎/兼容引擎）+凭据来源透明化（应用配置/pi CLI 同步/引擎凭据，正是上轮 Gemini 踩坑盲区）+「使用中」徽标/一键切换（useSupplierSwitch 共享 hook：pi 卡=select('pi')+model-config(modelProvider+模型)，其余 select(id)，后端零改动）+分组排序（使用中→已连接→未配置）；pi CLI 合成卡（检测到凭据但应用无记录）带「配置」入口预填 pi:xxx 表单；② **表单概念用户化**（新增 ProviderForm.tsx）——kind 四选按钮组与 protocol 四选项分段选择器移除（预设自带；手动新建仅「端点协议」二选一：OpenAI 兼容/Anthropic 兼容），编辑时只读类型徽标（切换类型=删除重建）；③ **ModelConfigModal 瘦身**——删「pi 的 LLM 提供商」与模型选择（消灭双头配置），只留推理强度/思考/流式+场景路由+当前供应商只读摘要；④ **ModelPicker 升级为 Orca 式两级切换器**——供应商列表（统一卡+引擎徽标+未连接禁用）+当前供应商模型区，选择收归输入框旁；入口职责收敛：供应商页（配置中心）/ModelPicker（日常切换）/SetupModal（引擎安装引导）/参数弹窗（推理参数+路由）不再重叠；⑤ i18n zh/en 各补 29 键。新增 build-supplier-cards.test.ts 8 用例（三类出卡/凭据来源判定/pi CLI 合成卡/引擎记录合并/模型并集/active 判定/分组排序/名称映射）。验证：全量 50 文件 492 用例全过（484 基线+8）、client tsc、vite build、ESLint 0 error |
| 2026-12-11 | 修复 | **pi 隔离凭据合并修复（用户报告：CLI `pi /login` 配置 Gemini 后应用报 `No API key found for google`）**：`syncIsolatedPiAuth` 旧策略是「应用存在任何 pi:* 记录就整体覆盖隔离 auth.json」——用户在 CLI /login 配的供应商（如 google）凭据被应用内 deepseek/zai 记录触发整体覆盖而丢失，导致 pi 子进程找不到 google 凭据、模型列表检测不出、发消息报错。修复为合并策略：CLI auth.json 打底原样保留（OAuth 等非 api_key 条目一并透传）+ 应用启用记录覆盖同名 + 禁用记录遮蔽删除同名 + 无应用记录时纯镜像（原行为保留）；函数新增 agentDir/cliAuthFile 注入参数支撑单测，返回值增加 providers 列表。pi-provider.test 新增 5 项合并语义用例（mock ModelProviderStore + 临时目录隔离）。验证：全量 49 文件 484 用例全过、三端 tsc、ESLint 0 error、真机验证隔离 auth.json 合并出 google 凭据 |
| 2026-12-10 | 发版 | **v2.7.3**（桌面版假死根治 + git 功能完善）：① **切换引擎假死根治**——桌面版安装包缺 dist/bridge/retry-policy.mjs（stage-dist 硬编码清单漏了新模块），claude-bridge 启动即 ERR_MODULE_NOT_FOUND 崩溃；叠加 claude-provider 的 exit handler 不 reject 启动 Promise → ensureStarted 全部等待者永久挂死（切换/发消息/status 全部假死）；修复：exit 时 reject（启动期退出立即报错而非假死）+ stage-dist 改通配 src/bridge/*.mjs 全量拷贝；② **git 功能 IDEA 化**——分支弹层（输入框上方）新增 Pull/Push/新建分支（可指定基准分支：本地/远程 ref，不用先切换）+ 搜索过滤 + 本地/远程分组展示（远程检出走 DWIM 自动建跟踪分支）；分支实时性：窗口聚焦刷新 + Changes 标签激活时 15s 轮询；切分支冲突列表不再把 untracked 当变更（git 语义：未跟踪文件直接带过去无需 stash）；变更列表默认隐藏未跟踪文件（?? 开关展开）；③ **测试环境隔离**——pi-rpc 测试补 ELECTRON_RUN_AS_NODE 清除（桌面版机器上预存失败）。验证：49 文件 479 用例，三端 tsc + vite build + ESLint 0 error |
| 2026-12-10 | 发版 | **v2.7.1**（MCP 远程化 + 热更新 + Skills 对齐 + 更新进度窗）：① **MCP 凭据热更新**——注册中心 onConfigChanged 变更通知 → 网关丢弃旧凭据上游连接，改密码/环境变量保存即生效，无需重启应用（修复 ones-api 改密码后仍 401）；② **MCP http/sse 远程型**——标准远程方言（type+url+headers），网关 createTransport 工厂（stdio/StreamableHTTP/SSE），连通性测试走 MCP initialize 握手（401/403 单独归因），URL 仅限 http/https（SSRF 防护），UI 类型三选；③ **Skills 渐进披露**——技能目录（name+description+SKILL.md 路径）注入首次执行 prompt，模型自主读全文执行（对齐 Anthropic Agent Skills），/name 手势注入保留双通道；**启用/禁用**——~/.aico/skills-disabled.json 独立存储，禁用不进目录/不参与手势注入，PUT /skills/:name/enabled + 列表开关；**frontmatter 完整解析**——parseSkillFrontmatter（name/description/allowed-tools/model，多行块支持）；④ **MCP 就绪日志静默化**——全就绪不打日志（基础设施静默、失败才报），prompt hint 精简单行（去逐 server 工具数清单）；⑤ **更新进度窗口卡**——下载中升级为进度条+速度+字节数卡（可最小化），electron-updater download-progress 全字段透传；⑥ **成本卡空态可见**——无数据时显示占位说明而非隐藏。验证：49 文件 472 用例，三端 tsc + vite build + ESLint 0 error，ones-api 网关实测拉取 CWXT-151147 认证通 |
| 2026-12-10 | 发版 | **v2.7.0**（模型供应商体系 v2 + openai-compat 引擎 + 成本闭环 + 设置中心重做）：① **数据模型**——models.json v2（protocol + ModelEntry 元数据/定价，惰性迁移零感知），API 契约单源（src/shared），17 家供应商预设表三用（表单/探测/元数据种子）；② **场景路由**——main/light 两档，轻量调用（Prompt 优化/需求摘要）可指向便宜供应商；③ **成本闭环**——三引擎 token 拆分上报，执行级累计 + estimateCostUsd 估算（USD），ContextIndicator 成本徽标；④ **openai-compat 执行引擎**——自建 agent loop + 平台工具面，DeepSeek/Kimi/GLM 等兼容端点直连执行（真实端点验证 tool loop/缓存计费）；⑤ **成本按供应商聚合**——GET /analytics/cost + 供应商页成本概览卡；⑥ **设置中心重做**——分组导航/就绪度 Hero/预设画廊/统一页头。46 文件 437 用例，三端 tsc + vite build + ESLint 0 error |
| 2026-12-10 | 新增 | **openai-compat 执行引擎 + 成本聚合面板 + 设置中心 UI 重做（同一分支续批）**：① **设置中心 UI 重做**——左侧分组导航（环境/模型与扩展/数据，accent 指示条）；环境体检重做（就绪度 Hero：环形进度+引擎 chips；检测项两列卡片网格）；模型供应商页整体重做（品牌瓦片卡片列表 + **预设画廊作为新建第一屏**（17 家两列卡片）+ 协议分段选择器 + 模型 chip 元数据内联摘要（200k · $3/$15））；DataSection/MCP/Skills 统一 SectionHeader；② **openai-compat 执行引擎**（docs/plans/2026-12-10-openai-compat-engine.md）——新建 openai-compat-provider（自建 agent loop：chat/completions 非流式 + tools/tool_calls 循环，maxTurns 映射 loop 上限，abort 全链路，reasoning_content→thinking 事件），工具经平台 REST 面消费（GET /tools 顶层数组 + POST /call，与 pi 扩展同构），usage 直报（prompt/completion/cached 拆分→v2 成本闭环）；CLIRunnerService 按记录 protocol 分发（anthropic→claude 引擎，openai-compat→新引擎）；**真实端到端验证**（智谱 Coding glm-4.6：5 轮 tool loop / usage 51.8k in·cache 38.3k / maxTurns 语义正确）；执行记录新增 providerId/model 归属字段（成本聚合依据）；③ **成本按供应商聚合**——cost-analytics 纯函数（归属 providerId 缺省回落 sessionEngine，成本优先用执行时快照、缺省按当前定价补算，无定价计数提示）+ GET /api/analytics/cost + 供应商页顶部成本概览卡（总成本+按供应商分列占比条，无定价提示）。排雷记录：平台 /tools 顶层是数组非 {tools:[...]}（冒烟幻觉工具调用的真因）；tsx 下 .mts/.ts 模块双实例假象（ESM/CJS 各建 gateway 单例，生产 CJS 无此问题）；vitest 数组双逗号空槽坑。验证：46 文件 437 用例、三端 tsc、vite build、真实端点冒烟全过 |
| 2026-12-10 | 新增 | **模型供应商体系 v2（分支 feat/model-provider-v2，按 docs/plans/2026-11-26-model-provider-v2.md 实施）**：① **数据模型**——models.json 升级 v2（`protocol: anthropic/openai-compat/pi-native` + `models: ModelEntry[]` 带 contextWindow/maxTokens/pricing/capabilities 元数据），load 惰性归一化 v1 字符串数组、save 落 v2，用户零感知；API 契约单源化（新增 `src/shared/model-provider-contract.ts`，前后端 re-export，消灭双份手写类型）；② **供应商预设表三用**——`provider-presets.ts`（17 家：表单预设 + 探测端点 + 模型元数据种子），`PI_PROVIDER_ENV_KEYS` 从 pi-provider 迁出共享，供应商页新增「从预设新建」下拉 + API 协议选择 + 逐模型元数据编辑器（上下文窗口/输入输出价，候选 chip 带种子徽标）；③ **场景路由两档**——config.json 新增 `cliProvider.routing: {main, light}`（取值域同 active：内置 id 或 kind=custom 记录），CLIRunnerService 按场景惰性创建独立 light Provider 实例（`runBridge` 新 options.scenario），Prompt 优化与需求拉取摘要两个轻量调用点接入（省钱主刀）；ModelConfigModal 新增路由分区（PUT /model-config 带 routing，变更即失效轻量缓存）；④ **用量/成本闭环**——CLIProviderResult 新增 usage、claude bridge / pi message_end / codex turn.completed 三引擎上报原始 token 拆分（codex 字段从 SDK .d.ts 静态确认），agent-execution 新增 tokenUsage 累计（累加语义）+ `estimateCostUsd` 纯函数估算（USD 定价，CNY 不计），ContextIndicator 新增成本徽标（$ 精确到 4 位小数/未配置定价提示）；openai-compat 协议本轮只存不跑（激活报错引导 pi 内置供应商，直连执行引擎另行立项）。验证：全量 424 用例（+17 v2 用例）、三端 tsc、vite build、ESLint 0 error（warn 149≤基线）、数据层冒烟（v1 迁移/加密落盘/种子合并/成本 $6 精确）全过 |
| 2026-11-26 | 修复 | **自动更新根因定案（实机全程复现，前两次修复方向都偏了）**：① **升级安装必败真根因：electron-builder NSIS 更新模式 atomicRMDir 超 MAX_PATH**——旧卸载器把 $INSTDIR 逐文件 Rename 到安装器临时目录（仅 --updated 启用），@aws-sdk/@smithy 深层 node_modules 使目录内最深路径 ~238 字符 + 临时前缀 ~39 字符 > 260 → Rename 必败 → 重试 5 次 → 「无法关闭，请手动关闭后重试」；解释了「卸载重装可以、升级必败」（卸载路径不走重命名）。修复：新增 build/installer.nsh（官方扩展点）customRemoveFiles 宏改普通 RMDir /r；自本版起生效，更早版本升级须先卸载；② **应用内更新：quitAndInstall 改 (true,true) 静默**（辅助式安装器「安装选项」页更新模式不自动跳过，卡向导等手点，实机复现；且仅 Silent+isForceRun 才装完自启）；③ beforeInstall 先置 quitting=true 堵「后端进程异常退出」弹窗竞态；④ 误诊存档：360 EDR 干预曾列为主嫌疑（确有 setup.exe 堆损坏崩溃记录），最终由路径长度证据定案排除 |
| 2026-11-23 | 新增 | **桌面版自动更新（electron-updater + GitHub Releases）**：此前发版只能用户手动去 Release 页下载覆盖安装，应用内无任何版本检测。① `electron-builder.yml` `publish:null` → github provider（oCo0c0/aico）——打包生成 app-update.yml 内置应用 + latest*.yml/*.blockmap 更新清单（CI 构建步骤 `--publish never` 不变，发布仍由 release job 统一上传）；② 新增 `src/electron/updater.ts`（启动 10s 后静默检查 + 6h 轮询，发现新版自动下载，`autoInstallOnAppQuit` 兜底退出即装；IPC `adw:update-check` 手动检查 / `adw:update-install` quitAndInstall）+ `update-support.ts`（纯函数支持性判定：仅 win NSIS 安装版 + linux AppImage 启用；portable 绿色版、未签名 mac、开发模式 no-op——mac 更新通道强制要求代码签名）+ 7 项单测；③ 前端 `hooks/useDesktopUpdate.ts`（订阅 `adw:update-state` 推送，isManualCheck 区分手动/静默检查）+ `components/UpdateNotice.tsx`（下载进度胶囊 / 下载完成「立即重启安装/稍后」卡片，仅手动检查失败才浮错误条）+ 设置中心高级页签「版本与更新」区（当前版本 `__APP_VERSION__` vite define 注入 + 手动检查/安装按钮）；④ `release.yml` 上传清单补 `*.yml`/`*.blockmap`（缺了桌面版检测不到更新）；preload/desktop.d.ts 补 `onUpdateState`/`checkForUpdate`/`installUpdate` 桥；⑤ **vitest 1.6.1→2.1.9**（排查发现 1.x 在本机全量测试 "No test suite found"——worker 与测试文件的 vitest 模块双实例，describe 注册进错误实例；22.23/22.15/20.18 三个 Node 版本均复现、HEAD 代码也挂，与业务代码无关；2.1.9 重构了 worker 状态注入修复，`test` 脚本同步改 `vitest run`，packages/adw-requirement-core 同步升级）。验证：35 文件 348 用例全过（341 基线 + 7 项更新支持性单测）+ 三端 tsc + vite build + ESLint 0 error。限制说明：macOS 未签名暂无应用内更新（走签名补齐后再开）；portable 版只能提示重下 |
| 2026-11-23 | 新增+重构 | **批次⑤：ESLint 接入 + 路由业务下沉 + 上传流式化 + 事件总线类型化**：① **ESLint 首次接入**（`eslint.config.mjs` 平面配置，eslint 10 + typescript-eslint + react-hooks 插件；策略=只抓真 bug 不动风格）：`pnpm lint` 0 error/151 warn（warn 分级见配置注释，unused-vars 90+ 处批量清理留批次⑥），CI 增加 lint 步骤；**抓到并修复 1 个真 bug**——`LogMessage.tsx` 的 `useState` 在提前 return 之后调用（组件在 tool/thinking 与其他 kind 间复用时钩子数不一致）；顺修 `plan.ts` 两处 `if(false)` 死分支与未用的 `isPipelineAgentMode`、六处无意义正则转义、字面 BOM 改 `﻿` 转义、`input.tsx` 空接口改类型别名、`appearance.ts` HSL 数组初始化依赖收尾 else 保证；② **路由业务下沉第一步**——plan.ts 的 XLSX 模板导出整块（TaskExportRow/HEADER_ALIASES/parseDropdowns/matchClosestEnum/pick/buildExportRow/injectTasksToTemplate，-249 行）下沉 `services/plan-template-service.ts`，路由只留参数校验与调度，新增 `readTemplateSheet` 包装 SheetJS 读取；③ **壁纸上传流式化**——`express.raw`（2GB 整包进内存）改 `pipeline(req → 生成器限流 → 临时文件)` + `store.addFromStream` 改名登记，4K 视频上传内存峰值 2GB→常量，超限 413、断连清理临时文件；④ **前端事件总线类型化**——新增 `lib/ws-events.ts`（`WsEventMap` 事件/载荷对照表 + `emitWsEvent`/`onWsEvent`），useWebSocket 12 个裸 `dispatchEvent(CustomEvent)` 与 3 个页面裸 `addEventListener` 全部切换，消灭 `e as CustomEvent` 断言与 any；⑤ 杂项：`ws-events` 补 `StoredRequirement` 导出（RequirementsPage）。验证：三端 tsc + vite build + vitest 34 文件 341 用例全过，ESLint 0 error |
| 2026-11-18 | 安全+优化 | **全局安全加固 + 可靠性/打包/前端四批次优化**（全局审查后的系统整改）：① **安全**——需求 id 路径遍历收口（`reqDir` resolve+`isPathWithinRoots`，恶意 id 抛 `HttpError(400)`，新增 6 用例回归）、git diff/conflict-diff 任意文件读封堵、CORS 默认收紧为仅本机回环来源（配置 `security.corsOrigin` 仍可覆盖）、skills `get()` 与 `delete()` 净化对称、SSRF 防护加固（IPv6/十进制 IP/169.254 云 metadata/重定向限深 5，`downloadFile` 改 async 同步 throw 转 rejection）、gateway apiKey 改 `x-api-key` 头下发不再拼 URL；② **可靠性**——`writeFileAtomic`（tmp+rename+EPERM 重试）统一 JsonStore 与需求存储落盘、WS 服务端心跳回收死连接+send 回调、execGit 超时（本地 30s/网络 120s）、MinerU/ASR fetch 补 AbortSignal.timeout、attachment pendingByOwner 过期清理、任务确认 abort 监听器移除、SIGINT 双注册收敛到 createServer（含 5s 强退兜底）、文件夹选择器 10 分钟兜底；③ **桌面/打包**——mac/Linux 隐藏到托盘后经 second-instance/Dock 恢复（托盘扩至 darwin）、Windows 退出改 IPC 关闭握手（`adw:shutdown` 走 SIGTERM 同款清理，5s 超时强杀，孙进程不再孤儿化）、electron-builder `mac.identity:null`、`@types/*`/i18next/react-i18next/react-joyride 移 devDependencies、release 缓存 key 跟随 electron 版本+SHA256SUMS、构建内联脚本抽 `scripts/stage-dist.mjs`；④ **前端**——路由级 lazy+首访挂载（主包 1.35MB→178KB）+vendor 四分包、WS 无限重连（30s 封顶+online/visibility 立即重试）、9 页轮询活跃门控（`usePageActiveRef`，隐藏页/隐藏标签页暂停）、api.ts 统一 ApiError 契约+可选 signal、wallpaper-store 补 `res.ok`。验证：server/electron/client 三端 tsc + vite build + vitest 34 文件 341 用例全过 |
| 2026-10-12 | 替换 | **吉祥物换装轴伊 Joi 双衣装 + 轴芯鲸鱼娘，整体撤掉 Live2D**（用户否决 Live2D：加载不出来 + 形象不满意，指定参考开源主题 github.com/tpmoonchefryan/dsh-joi-channel-theme）。素材：该仓库 `stuff/Stuff for Use/` 三张对齐版 2×2 四格精灵图源 PNG，经 `scripts/fetch-joi-mascot.mjs`（复刻其 gen-assets 管线：LANCZOS 512 + WebP 无损/q95 取小，PIL）压成 `src/client/public/mascot/{joi-flowers,joi-library,zhouxin}.webp` 合计 265KB（替代 Live2D 18.5MB，安装包同步减负），署名 LICENSE-ASSETS.md/THIRD_PARTY_NOTICES.md 随目录落盘（素材 **CC BY-NC-SA 4.0**：署名+非商业+同方式共享；仓库代码 MIT）。实现：`pets.tsx` 重写为纯 div + `backgroundSize:200%` + `backgroundPosition` 换格（格序沿用主题 CELL 常量 idle[0,0]/happy[1,0]/typing[0,1]/sad[1,1]），`MascotMood` 契约与 PetAvatar 签名不变，MascotWidget/PetRoot/tabs-appearance 零改动；`onPetTap` 总线照旧 → `.joi-pet--tap-l/r` 挤压动画；`.joi-pet--typing` 颠动（index.css 删 .live2d-pet 块）。**零运行时依赖**：无动态 import、无 WebGL、无异步初始化，静态资源同源加载，不存在 Live2D「转圈加载不出来」的失败模式。删除：Live2dPet.tsx、models.ts、public/models/live2d/、live2dcubismcore.min.js、pixi.js/pixi-live2d-display 依赖（node_modules 残留下次 pnpm install 自清）、download-live2d-models.mjs/l2d-smoke.cjs。app-store PetForm union 切 `'joi-flowers'|'joi-library'|'zhouxin'`（旧 hiyori…/kitty… 存量自动回落）。验证：client tsc + vite build（2600 模块，主包 1.35MB 不变）+ dist/client/mascot/ 产物核对 |
| 2026-10-12 | 更新 | **吉祥物换装 Live2D 动漫少女**（用户要求把三款自绘动物 SVG 换成动漫女角色）：初音未来/崩坏等 IP 因许可不可打包进应用，选用 **Live2D 官方免费示例模型**（Cubism Sample models，允许再分发的免费素材）。前端 `components/mascot/` 新增 Live2dPet.tsx（pixi.js@6 + pixi-live2d-display/cubism4，透明背景、fitModel 适配、mood→表情/动作映射、点击 Tap 动作 350ms 节流、StrictMode 双挂载安全）+ models.ts（五款形态注册表：hiyori 日和莉 / haru 小春 / rice 米雪儿女仆 / natori 名取银发 / mao 真绪）；pets.tsx 重写为 PetAvatar→Live2dPet 委托（MascotMood 契约不变，MascotWidget/PetRoot/useAgentActivity 零改动）；paw-tap.ts 改事件总线；app-store PetForm union/默认值/导入合并切 hiyori（旧 kitty/shiba/penguin 自动回落）；locale 五形态文案、index.css 删 .bongo-cat 动画块。资源 `src/client/public/models/live2d/`（五模型 18.5MB，model3.json 已剔除未下载引用）+ `public/live2dcubismcore.min.js` + LICENSE/NOTICE。许可详见 `src/client/public/models/live2d/Live2D-LICENSE.md`；桌面打包体积 +18.5MB。**（本行方案已被上一行 Joi 方案整体替换，仅留档）** |
| 2026-09-29 | 更新 | **项目全局更名 Aico 收尾**（展示名/打包名此前已改，本次补齐底层标识与数据目录）：① **数据目录 `~/.ai-dev-workbench` → `~/.aico`**——新增 `src/shared/app-data-dir.ts`（服务端 constants / CLI / Electron 主进程三方共用的单一事实来源），模块加载即完成一次性迁移：新目录已存在→不碰旧目录、旧目录存在→同卷 `rename` 原子改名零拷贝、迁移失败（旧实例占用/跨卷）→**退回旧目录继续用**绝不落空目录；`tsconfig.server.json` include 补 `src/shared/**/*`（electron 侧本就含）；② npm 包名 `@along/ai-dev-workbench` → `@along/aico`（README 安装命令同步；bin `adw` 与插件 scope `@along/dsh-adw`/`@along/adw-requirement-core` 按用户决定保留）；③ 仓库路径引用 `ai-dev-workflow` → `aico`（DataSection 导出文件名/标签、pi-provider.test 假路径、文档示例；**磁盘目录需自行改名并重挂 dsh 插件 link**）；④ 插件内核 MCP client 标识 `ai-dev-workbench` → `aico`（src + lib 生成物同步）；⑤ en.json appTitle 对齐 zh 为 AICO；pi-provider 的 PI_SESSIONS_ROOT/PI_AGENT_DIR 收敛到 APP_DATA_DIR 常量。**特意不改**：localStorage `ai-workbench-*` 偏好键（内部实现细节，改了会重置用户设置）。验证：server/electron/client 三端 tsc 通过；迁移逻辑 4 用例（改名迁移/幂等/全新安装/失败回退）单测 + 冒烟全过；vitest 受会话沙箱 spawn 限制未跑（路径断言类测试经全仓扫描确认无旧名残留） |
| 2026-09-24 | 新增 | **会话归属与跨引擎连续性**（用户报「历史任务再执行提示 *pi 会话不存在或已失效*」）：明确并落实会话数据模型 —— **会话实体（模型上下文）由各引擎自己托管**（claude：`claude-home/projects/<cwd编码>/<id>.jsonl`；pi：`pi-sessions/<cwd净化名>-<md5(cwd)>/<时间戳>_<id>.jsonl`；codex：`codex-home/sessions/**/rollout-*.jsonl`），应用侧 `agent-executions/<id>.json` 存的是**展示用对话日志 + 会话指针**。本次：① 指针带引擎标记（`sessionEngine`），换引擎不再把 A 的会话 id 交给 B 后静默开新会话，而是明确提示「会话属于 X、当前为 Y」并用应用侧对话摘要（`utils/transcript.js`，≤12k 字符）注入本轮 prompt 延续上下文；② 引擎侧 `canResumeSession` 存在性判定（claude 缺失时从用户 CLI 目录按需补迁；pi 三级查找；codex 查 rollout）；③ codex 指针改为真实 threadId（此前服务重启必定开新会话）；④ pi 会话目录键归一化 + 按 id 全库回退（工作区改名/路径写法差异不再导致会话失效） |
| 2026-09-20 | 发版 | **v2.5.0**（tag 已建，产物 release/Aico-2.5.0-setup/portable.exe）：① 壁纸库（/api/wallpapers + 界面后方视频壁纸层 + 选择弹窗 + 液态玻璃配方升级）；② 悬浮快捷设置面板（顶栏调色按钮，六页签：壁纸/外观/字体/吉祥物/效果/高级；配色/玻璃颜色/字体颜色/字重/光标/真透明度语义；修复自定义字体输入框）；③ Bongo Cat 桌面宠物（三款自绘形态，agent 活动流+键鼠输入镜像双路敲击，透明置顶悬浮窗，桌面端去重）；④ UI 偏好服务端持久化（/api/ui-preferences → ui-preferences.json，修复多来源/换端口设置不一致）；⑤ 玻璃顶栏（自绘窗口控制按钮替代不透明原生覆盖层）；⑥ 环境体检（/api/system/env-check + 设置中心分区：claude/codex/pi 三选一 + node/git 就绪检测与安装指引）；⑦ 桌面版依赖与 bridge 同步升级（claude-agent-sdk 0.3.278，thinking/effort 一等选项） |
| 2026-09-20 | 更新 | 悬浮快捷设置面板 + 桌面宠物（二期，继续参考 dsh-wallpaper-engine）：① 顶栏调色按钮唤出 FloatingSettingsPanel 右侧悬浮玻璃抽屉（六页签 壁纸/外观/字体/吉祥物/效果/高级，framer-motion 滑动胶囊指示器，页签持久化，非模态可边调边看）；② 外观页签替换原 AppearanceSection：配色（6 预设+自定义取色，applyAccent 覆盖 --brand/--primary/--ring/--bg-glow-*）+ 玻璃颜色（6 预设+自定义+跟随主题，applyGlassColor 覆盖 --glass-*-bg）+ 主题/透明度/背景照片(经典)/语言；③ 字体页签自外观分区迁移（lib/font-options.ts 抽共享）；④ Bongo Cat 桌面宠物：components/mascot/（BongoCat 纯 SVG 打字猫 + useAgentActivity 独立 /ws 连接推导 typing/happy/sad + MascotWidget Web 右下角降级 + PetRoot 宠物窗口分支）+ main.tsx ?pet=1 分支 + Electron 透明置顶不可聚焦悬浮窗（main.ts createPetWindow，IPC adw:set-pet-visible，托盘最小化后宠物仍实时反映任务动态）；⑤ 吉祥物偏好（开/大小/气泡）localStorage 持久化；验证：client+electron tsc 通过、vite build 通过、dist:win 重打包成功（2.4.2） |
| 2026-09-20 | 更新 | 壁纸库功能落地（设计参考 dsh-wallpaper-engine，MIT）：服务端 `WallpaperStoreService` + `/api/wallpapers` 路由（octet-stream 上传 2GB 上限、sendFile Range 206 媒体流、前端 canvas 生成缩略图、软删除隐藏/恢复、设置持久化 `~/.aico/wallpapers/` 端口无关）；前端 `wallpaper-store`（localStorage 秒开缓存 + 服务端事实源合并、300ms 防抖持久化）+ `WallpaperLayer`（body 下 z:-2 壁纸层 + z:-1 scrim portal，播放意图/元素真实态分离、AbortError 自动补播、换源前 pause+清 src 释放解码器、遮挡暂停三档）；`index.css` 升级 iOS 液态玻璃配方（镜面高光渐变 + 内阴影三件套 + 模糊-饱和度联动 + @supports 近实色回退 + `body[data-wallpaper-active]` 玻璃更透/浅色文字压深/边框增强）；设置中心新增「壁纸」分区（八效果滑杆 accent 填充、胶囊开关、黑胶唱片、倍速/翻转/适配）+ 壁纸选择弹窗（缩略图网格、类型过滤、隐藏恢复、上传自动应用）；中英文案齐备。验证：双端 tsc 通过、vite build 通过、API 全链路冒烟（上传/清单/Range 206/缩略图/设置/隐藏/删除/落盘）通过；vitest 受会话沙箱 spawn 限制未跑（既有测试不导入新模块，无回归影响面） |
| 2026-09-11 | 优化 | 桌面安装包瘦身 252.7→140.9MB：electron-builder files 剔除 AI 引擎平台二进制（@anthropic-ai/claude-agent-sdk-{win32,darwin,linux}-*、@openai/codex-{win32,darwin,linux}-*，约 500MB，BYO-CLI 设计），compression 升 maximum。运行时回退链：claude 桥接 `resolveClaudeCliPath` 增原生安装器（~/.local/bin/claude[.exe]）与 PATH 查找（where/which，仅真实可执行、跳过 .cmd/.ps1 shim）；codex `createClient` 在 SDK 自有平台包全部不可解析时经 `codex-binary.ts`（`getNpmGlobalRoot` execPath 推导优先、npm root -g 兜底；`resolveSystemCodexBinary` 兼容嵌套/平铺 × bin/codex 子布局）定位系统二进制并传 `codexPathOverride`。真机验证：nvm 布局 codex.exe 与原生 claude.exe 均解析成功 |
| 2026-09-11 | 更新 | 桌面版里程碑 1（分支 feat/desktop-electron）：新增 `src/electron/` 模块（Electron 壳，服务端以 ELECTRON_RUN_AS_NODE 子进程启动、GUI PATH 修复、ADW_PORT 端口协调）；`package.json` main 指向 `dist-electron/electron/main.js`，新增 `dev:desktop`/`build:electron`/`dist:win|mac|linux` 脚本；electron-builder 三平台打包（asar:false 保证 pi 扩展真实路径可读）；electron 锁定 39.x。服务链路冒烟通过（SPA 200 + API 200）；测试套件有 8 个预存失败（基线复现，与本变更无关），详见 `docs/plans/2026-09-10-desktop-electron.md` |
| 2026-07-23 | 修复 | 附件面板重定义「解析输入清单」语义（主应用 + 插件内核 store 同步）：只保留 ① 原有真实 http URL 的附件（解析端可按 URL 下载）② 已本地化且被文档引用的（URL 改写为本地地址）；wiki 源整页历史图（无 URL hash 资源）未被文档引用的一律不下载不列出；收集/改写不再要求附件自带 URL（空 URL 的 `[Image:]` 引用也能走 wiki token 下载）；下载失败的标记改写为明示 `[图片未下载：x]` 不再伪造本地链接；占位文本 URL（非 http）视同无 URL。契约 prompt 加「无真实 URL 时省略 url 字段」。实测 CWXT-129290 附件 9→2（文档实际引用数），全部本地 URL |
| 2026-07-23 | 修复 | MCP 注册中心文件格式标准化为 mcpServers 方言（用户反馈自造格式）：`~/.aico/mcp-servers.json` 读写 `{"mcpServers":{name:{type:"stdio",command,args,env}}}`，停用写 `disabled:true`、非手动导入保留 `source`；兼容读取旧 `{version,servers:[...]}` 并在下次保存自动迁移（真实文件已迁移）；插件内核 mcp-config 补显式 `type`、http 型标准 `headers` 键、`disabled` 读取 |
| 2026-07-23 | 修复 | ONES wiki 图片 0/N 全挂：任务描述里的 wiki 链接是 `/team/{t}/page/{uuid}`（无 space 段），`getWikiPageUuids` 旧正则强制 space 段匹配不到 → 兜底拿任务 UUID 当 wiki 页必 404；放宽路由正则与 ai-dev-requirements 对齐（space 可选 + descriptionText 一并扫描 + URL 解码），主应用与插件内核双份同步；附件本地化范围收敛为图片 + Excel（xls/xlsx/xlsm），其他格式保留源链接不下载；fetch prompt 加"图片标记原样保留"约束（模型压缩正文丢 `[Image:]` 标记）。实测 CWXT-129290：9/9 张图落盘、附件全本地化 |
| 2026-07-23 | 更新 | dsh-adw 插件同步主应用 agent 中介架构（`packages/dsh-adw` 0.4.0 + `packages/adw-requirement-core` 0.3.0）：内核删 per-source 适配器（`requirement-sources` 收敛为中立数据模型 + JSON 契约映射器），新增 `agent-fetch.ts`（AgentLlm 端口 + agent 循环 + 与本体同款 JSON 契约 prompt）；`mcp-bridge.ts` 重写为纯 MCP 传输池（listServerTools/callServerTool，`<server>__<tool>` 前缀路由）；宿主新增 `host/agent-llm.ts`（ctx.llm 适配 + 模型解析：设置项 > agentDefaultModel > 首个 provider），inject 增加 `llm`；路由删 sources 目录/安装端点、客户端收敛为纯 MCP 服务器管理；顺手修复 store `withTimeout` 定时器泄漏 |
| 2026-07-23 | 修复 | pi 引擎 agent 拉取"看不到 MCP 工具"：移除 spawn 的 `--tools` 硬白名单（静默禁用扩展平台工具，主因）；平台扩展工具注册挪到 async factory 顶层（rpc 模式下 `session_start` 注册不进首轮模型工具清单）；网关/扩展冷启动容错（per-server 软超时、降级目录短冷却、空目录重试、白名单定向枚举） |
| 2026-07-23 | 更新 | 需求拉取全面 agent 中介化（`requirement-agent-fetch.ts`，标准 MCP 消费模式）：AI 引擎动态面对已挂载 MCP 工具读 schema 自主调用；删除 per-source 适配器与 `mcp-bridge-service.ts`，新增需求源零代码（配置 MCP server 即可） |
| 2026-07-22 | 更新 | Pi 后端重构为 RPC 子进程 harness（process-per-run + adw 平台扩展）；平台层新增 `/api/platform` REST 面；README.md / README_ZH.md 按真实架构重写（删除虚构的 Agent 系统章节） |
| 2026-07-21 | 创建 | 初始化架构文档，全仓扫描完成 |
