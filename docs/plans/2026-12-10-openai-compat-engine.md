# OpenAI 兼容端点执行引擎（openai-compat-provider）实施计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 让 models.json 中 `protocol='openai-compat'` 的供应商记录（DeepSeek/Kimi/GLM/OpenRouter 等）可以**直接作为执行引擎**跑 agent 任务——补齐 v2 数据模型中"只存不跑"的最后一块。

**Architecture:** 新建 `openai-compat-provider.ts` 实现 `CLIProvider` 接口：自建 agent loop（chat/completions + tools + tool_calls 循环），工具经平台 REST 面消费（GET /tools 列目录、POST /call 执行，x-api-key 认证），与 pi 扩展消费方式同构。`CLIRunnerService` 的自定义记录路由按 `protocol` 分发：anthropic → claude 引擎（现状不变），openai-compat → 新引擎。

**Tech Stack:** 原生 fetch（SSE 流式解析）+ 现有 MCPGateway 平台面 + Vitest。

---

## 0. 背景与决策

### 0.1 为什么自建 loop 而不是复用现有引擎

- claude/codex 引擎被各自 SDK 锁定协议；pi 引擎的 provider 体系是黑盒（凭据自管）。
- OpenAI 兼容 chat/completions 是事实标准（DeepSeek/Kimi/GLM/Qwen/OpenRouter/Groq 全兼容），自建 loop ~500 行，工具面直接复用平台 REST 网关——不引入新依赖。
- v2 数据模型已就位：记录带 `protocol`/`baseUrl`/`apiKey`/`models: ModelEntry[]`，只差执行引擎。

### 0.2 关键决策

- **D1 非流式优先**：chat/completions 用非流式（`stream:false`）+ 每轮工具事件经 `onOutput` meta 上报（tool_use/tool_result/usage）。流式 SSE 是增强项，不做进本计划（长思考场景文本可见性靠 per-turn 的思考内容上报兜底）。
- **D2 工具面 = 平台 REST**：`GET {platform}/tools` + `POST {platform}/call`。启动时若网关未就绪，降级为纯对话（无工具），日志提示。
- **D3 会话 = 应用侧历史**：无引擎侧会话文件；`canResumeSession` 返回 false（现有机制明确降级为摘要延续，不静默开新会话）。单次 run 内多轮 tool loop 由 provider 自己维护 messages 数组。
- **D4 maxTurns = loop 上限**：`input.maxTurns` 映射为 tool-loop 最大轮数（每轮一次模型调用）；到达后返回 `maxTurnsReached: true`（现有续跑机制直接复用）。
- **D5 usage 直报**：OpenAI 响应自带 `usage.prompt_tokens/completion_tokens`（多数兼容端点还带 `prompt_tokens_details.cached_tokens`）→ 映射到 v2 的 `LlmUsage` + `onOutput({type:'usage'})` meta 通道，成本闭环直接生效。
- **D6 kind 归属**：记录 kind 保持 'custom'；引擎 id = `'openai-compat'`（新内置 provider id）。`CUSTOM_MODEL_ENGINE_ID` 语义收窄为「protocol=anthropic 的 custom 记录」。

### 0.3 明确不做

- 流式 SSE（增强项，后续单独提）
- OpenAI Responses API（只做 chat/completions，兼容面最大）
- 多模态图像输入（vision 模型的 image_url 消息）
- provider 侧 prompt cache 控制

---

## Task 1：OpenAICompatProvider 骨架 + 注册（TDD）

**Files:**
- Create: `src/server/services/cli-providers/openai-compat-provider.ts`
- Modify: `src/server/services/cli-providers/index.ts`（注册表登记）
- Test: `src/server/services/cli-providers/openai-compat-provider.test.ts`

**实现要点：**

```ts
// capabilities: supportsPermission=false, supportsRuntimeMcp=false（工具走平台面，不走注入）,
//   supportsMaxTurns=true, supportsCustomEndpoint=true（自己就是自定义端点引擎）,
//   supportsReasoningEffort=false, supportsExtendedThinking=false
// id: 'openai-compat', label: 'OpenAI Compatible'
// run(input):
//   1. 从 CLIRunnerService 注入的 modelRecord（setModelRecord）读 baseUrl/apiKey/defaultModel
//   2. 组 system prompt（workspace 上下文 + 工具使用规范 + 输出规范，精简 ~40 行）
//   3. 拉平台工具目录 GET {platform}/tools → OpenAI tools 格式映射
//      {type:'function', function:{name, description, parameters: inputSchema}}
//   4. loop（≤ maxTurns 轮）：
//      POST {baseUrl}/chat/completions {model, messages, tools, tool_choice:'auto'}
//      → choice.finish_reason === 'tool_calls'：执行每个 tool_call（POST {platform}/call）
//        → onOutput('', {type:'tool_use', toolName, toolInput, toolUseId})
//        → 结果回填 messages[{role:'tool', tool_call_id, content}]
//        → onOutput('', {type:'tool_result', toolUseId, isError})
//      → finish_reason === 'stop'：onOutput(delta.content)；break
//   5. usage：每轮响应 usage → onOutput('', {type:'usage', usedTokens, contextWindow: entry.contextWindow ?? 0,
//      inputTokens, outputTokens, cacheReadTokens})；result.usage 汇总
//   6. abort signal：每轮 fetch 已挂 signal；loop 间检查
//   7. 错误：HTTP 非 2xx → throw（runBridge 转 exitCode 1）；401/404 给出明确提示（key 无效/模型不存在）
```

**Step 1: 失败测试**（fetch mock：第一轮返回 tool_calls、第二轮返回 stop；断言 loop 行为/usage/meta 事件序列）
**Step 2: 实现**；**Step 3: 全量测试 + commit**

## Task 2：CLIRunnerService 协议路由

**Files:**
- Modify: `src/server/services/cli-runner-service.ts`
- Test: 追加 cli-runner-service.test.ts

**改动：**
- `readCustomRecord` 返回后按 `rec.protocol` 分发：`'openai-compat'` → `getProvider('openai-compat')` + `setModelRecord`；其余（anthropic/缺省）→ 现状 claude 引擎
- 涉及点：constructor、switchProvider、createConfiguredProviderFor（三处共用一个 `resolveEngineForRecord(rec)` helper）
- system.ts 的 `isKnownProvider` / provider 目录合并逻辑不变（custom 记录仍然 kind='custom'，catalog 条目 meta.protocol 已有）

**测试：** 临时目录写 models.json（protocol='openai-compat' 的记录）→ `new CLIRunnerService(recordId)` → 断言 `getActiveEngineId() === 'openai-compat'`。

## Task 3：模型供应商页激活引导 + 端到端冒烟

**Files:**
- Modify: `src/client/pages/ModelProvidersPage.tsx`（协议分段选择器 openai-compat 的 hint 改为「已支持直连执行」）
- Modify: locale（protocolOpenaiHint 文案）
- 文档：CLAUDE.md changelog

**冒烟（真实端点，手动）：** 用用户已配的 GLM/DeepSeek key 跑一次 agent 执行 → 观察 tool loop、usage 徽标、成本估算。

---

## 风险

1. 各家兼容端点的 tool_calls 格式细节差异（如 GLM 的 reasoning_content 字段）——解析层容错：未知字段忽略，tool_calls 缺失按纯文本处理。
2. 平台面未启动（单测/冷启动）→ 无工具纯对话降级，不 crash。
3. maxTurns 未传时默认 25 轮上限（防失控）。
