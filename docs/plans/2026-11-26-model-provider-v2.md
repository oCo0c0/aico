# 模型供应商体系 v2（协议字段 + 模型元数据 + 场景路由 + 用量成本闭环）实施计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 把 models.json 从「kind + 模型名列表」的扁平结构升级为「协议 + 模型元数据 + 场景路由 + 用量/成本闭环」的完整供应商体系，同时保持对现有 v1 数据和全部现有调用链路的完全向后兼容。

**Architecture:** 三阶段递进——Phase A 落数据模型（新增 `src/shared/model-provider-contract.ts` 单源契约 + `models.json` schema v2 迁移 + 供应商预设表三用化）；Phase B 落场景路由（`config.json` 增加 `cliProvider.routing`，主力/轻量两档，`runBridge` 按场景选 Provider）；Phase C 落用量闭环（`CLIProviderResult.usage` → agent-execution 累计 → 成本估算 → API/前端展示）。全程不推翻现有 `CLIProvider` 抽象与 `CLIRunnerService` Facade。

**Tech Stack:** TypeScript (ES2022/CommonJS server, ESM client)、Express 4、Vitest、React 18 + Tailwind。

---

## 0. 背景：现状与根因（执行前必读）

### 0.1 现有链路（精确到文件）

| 环节 | 文件 | 现状 |
|---|---|---|
| 数据模型 | `src/server/services/model-provider-types.ts` | `models: string[]`（只有名字）；`kind: claude/codex/pi/custom` 混淆「引擎」与「API 协议」 |
| 存储 | `src/server/services/model-provider-store.ts` | AES-256-GCM 加密、listSafe 脱敏、v1 文件格式 `{"version":1,"providers":[...]}` |
| 路由 | `src/server/routes/model-providers.ts` | GET /、POST /models/fetch（只读探测）、POST /、DELETE /:id |
| 探测端点表 | `src/server/services/cli-providers/pi-provider-endpoints.ts` | `PI_PROVIDER_ENDPOINTS` 18 家供应商，**只用于测试连接**，未用于表单预设 |
| pi env 键表 | `src/server/services/cli-providers/pi-provider.ts:390` | `PI_PROVIDER_ENV_KEYS` 私有常量 |
| 自定义端点执行 | `src/server/services/cli-providers/claude-provider.ts:442-445` | `setModelRecord` → `ANTHROPIC_BASE_URL/ANTHROPIC_API_KEY/ANTHROPIC_MODEL`（仅 Anthropic 协议） |
| 激活模型 | `src/server/services/config-service.ts:68` | `cliProvider.active` 全局单选；`models` map 存 per-provider 运行参数 |
| Facade | `src/server/services/cli-runner-service.ts` | `CUSTOM_MODEL_ENGINE_ID` 路由 custom 记录到 claude 引擎；`createConfiguredProvider()` 任务级工厂 |
| 轻量调用 | `src/server/routes/prompts.ts:103`、`src/server/services/requirement-agent-fetch.ts:329` | 硬编码 `reasoningEffort: 'low'`，**无法换供应商** |
| 用量 | `src/bridge/claude-bridge.mjs:269-276` → `claude-provider.ts:698` → `agent-coordinator.ts:398` | 只报 `usedTokens`（上下文占用），**无 input/output token 拆分、无成本** |
| 前端 | `src/client/pages/ModelProvidersPage.tsx`（911 行）、`src/client/types/model-provider-types.ts` | 前后端类型**手写双份**（已漂移）；表单无预设、无模型元数据 |

### 0.2 设计决策

- **D1 契约单源**：API 视图类型（`SafeModelProviderRecord`、`ProviderPreset` 等）放 `src/shared/model-provider-contract.ts`，server/client 双端 re-export。先例：`src/shared/app-data-dir.ts`。需给 `tsconfig.client.json` 的 include 加 `src/shared/**/*`。
- **D2 protocol 是执行路由字段**：`'anthropic' | 'openai-compat' | 'pi-native'`。语义：
  - `anthropic` + kind `custom` → 走 claude 引擎 `setModelRecord`（**现有路径，保持不变**）
  - `pi-native` → pi 引擎凭据注入（现有路径）
  - `openai-compat` → **本阶段只存储/探测/校验，不直接执行**（激活时给出明确报错，引导用 pi 内置供应商）。直连 OpenAI 兼容端点的执行引擎是独立后续计划（见「不做」）。
  - 旧记录无 protocol 时按 kind 推断（claude→anthropic，pi→pi-native，custom→anthropic，codex→留空）。
- **D3 模型元数据可选**：`ModelEntry {id, label?, contextWindow?, maxTokens?, pricing?, capabilities?}`。缺省字段一律 `undefined`（不写 JSON），前端不渲染。**不强制**任何供应商填齐——渐进增强。
- **D4 v1→v2 迁移惰性化**：load 时把 `models: string[]` 归一为 `ModelEntry[]`；首次 save 落 `version: 2`。用户无感，不需要一次性迁移脚本。
- **D5 场景只做两档**：`routing: {main?, light?}`。不搞 per-flow 路由表（YAGNI）。取值域与 `active` 相同（内置引擎 id 或 kind=custom 记录 id）。`main` 缺省回落 `active`；`light` 缺省回落 `main`。
- **D6 用量走现有事件通道**：复用 `onOutput('', {type:'usage', ...})` meta 通道，**扩展字段**（inputTokens/outputTokens/cacheRead/cacheWrite），不新增传输机制。成本由服务端按 ModelEntry.pricing 计算，引擎不报成本。
- **D7 预设表三用**：`provider-presets.ts` 统一承载（表单预设、探测端点、模型元数据种子），`PI_PROVIDER_ENV_KEYS` 从 pi-provider.ts 迁出共享。

### 0.3 明确不做（本计划范围外）

1. **OpenAI 兼容端点直连执行引擎**（自带 agent loop + tool calling）——工作量大，单独立项。
2. 多 key 池 / failover / 429 退避 / 余额查询。
3. 按 flow 的精细化路由（plan 用 A、执行用 B……）——先验证两档是否够用。
4. Ollama / vLLM 本地模型发现。
5. Electron safeStorage 替换 .secret-key（保持现状，文档明示边界即可）。
6. ModelProvidersPage 911 行的整体拆分（本计划只做植入式修改，整体重构另行立项）。

---

## Phase A：数据模型 v2 + 契约单源 + 预设表

### Task 1：共享契约模块 `src/shared/model-provider-contract.ts`

**Files:**
- Create: `src/shared/model-provider-contract.ts`
- Modify: `tsconfig.client.json`（include 加 `src/shared/**/*`）

**Step 1: 修改 tsconfig.client.json**

```json
  "include": [
    "src/client/**/*",
    "src/types/**/*",
    "src/shared/**/*"
  ],
```

**Step 2: 创建契约模块（完整代码）**

```ts
/**
 * @module model-provider-contract
 * @description 模型供应商契约类型（前后端单源）。
 *
 * 服务端 `src/server/services/model-provider-types.ts` 与前端
 * `src/client/types/model-provider-types.ts` 均从此 re-export，消灭双份手写拷贝。
 * 本文件禁止引入任何端侧依赖（Node/Express/React 均不允许）。
 */

/** API 协议：执行链路如何调用该供应商端点（执行路由的依据） */
export type ProviderProtocol = 'anthropic' | 'openai-compat' | 'pi-native';

/** 模型供应商种类（引擎归属，保留兼容） */
export type ModelProviderKind = 'claude' | 'codex' | 'pi' | 'custom';

/** 记录来源：external=外部 CLI 导入 / manual=用户手动添加 / builtin=内置 */
export type ModelProviderSource = 'external' | 'manual' | 'builtin';

/** 模型能力标签 */
export interface ModelCapabilities {
    /** 支持图像输入 */
    vision?: boolean;
    /** 支持工具调用 */
    tools?: boolean;
    /** 支持扩展思考 */
    thinking?: boolean;
}

/** 单模型定价（每百万 token；货币缺省 USD） */
export interface ModelPricing {
    inputPerM: number;
    outputPerM: number;
    cacheReadPerM?: number;
    cacheWritePerM?: number;
    currency?: 'USD' | 'CNY';
}

/**
 * 单个模型的元数据（models.json v2：providers[].models 数组元素）。
 * 除 id 外全部可选——缺省字段不落盘、前端不渲染（渐进增强，不强制填齐）。
 */
export interface ModelEntry {
    /** 模型 id（API 端点接受的名称，如 'deepseek-chat'） */
    id: string;
    /** 显示名（如 'DeepSeek Chat'） */
    label?: string;
    /** 上下文窗口（token 数，用于上下文指示与预算） */
    contextWindow?: number;
    /** 最大输出 token 数 */
    maxTokens?: number;
    /** 定价（用于成本估算） */
    pricing?: ModelPricing;
    /** 能力标签 */
    capabilities?: ModelCapabilities;
}

/** 供应商预设（GET /api/model-providers/presets 的元素，服务端 provider-presets.ts 生成） */
export interface ProviderPreset {
    /** 预设 id（与探测端点表同源，如 'deepseek'） */
    id: string;
    /** 显示名 */
    label: string;
    /** API 协议 */
    protocol: ProviderProtocol;
    /** 建议的记录 kind */
    kind: ModelProviderKind;
    /** 默认 Base URL */
    baseUrl: string;
    /** 官网/控制台地址 */
    website?: string;
    /** 一句话说明 */
    note?: string;
}

/** 用量（执行结果与累计视图共用；字段可选=引擎尽力报告） */
export interface LlmUsage {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    /** 成本（USD，服务端按 ModelEntry.pricing 计算，引擎不报告） */
    costUsd?: number;
}

/** 对外暴露的安全视图（apiKey 脱敏为布尔标记 + 掩码；models 升级为 ModelEntry[]） */
export interface SafeModelProviderRecord {
    id: string;
    kind: ModelProviderKind;
    label: string;
    enabled: boolean;
    /** 是否已配置 API Key */
    hasApiKey: boolean;
    /** API Key 掩码（如 sk-…abcd） */
    apiKeyMasked?: string;
    /** API 协议（v2；旧记录按 kind 推断后回填） */
    protocol?: ProviderProtocol;
    baseUrl?: string;
    env?: Record<string, string>;
    models: ModelEntry[];
    defaultModel?: string;
    source: ModelProviderSource;
    importedFrom?: string;
    importedAt?: string;
    updatedAt: string;
}
```

**Step 3: 三端类型检查**

Run: `npx tsc -p tsconfig.server.json --noEmit && npx tsc -p tsconfig.client.json --noEmit`
Expected: 0 error（新文件无人引用，纯增量）

**Step 4: Commit**

```bash
git add src/shared/model-provider-contract.ts tsconfig.client.json
git commit -m "feat(model-provider): add shared contract types (protocol/ModelEntry/LlmUsage/preset)"
```

---

### Task 2：服务端类型切换到共享契约 + v2 记录结构

**Files:**
- Modify: `src/server/services/model-provider-types.ts`（重写为 re-export + 服务端内部类型）
- Test: `src/server/services/model-provider-types.test.ts`（新建）

**Step 1: 写失败测试（协议推断逻辑）**

```ts
import {describe, expect, it} from 'vitest';
import {inferProtocol} from './model-provider-types.js';

describe('inferProtocol（旧记录协议推断）', () => {
    it('kind=claude → anthropic', () => {
        expect(inferProtocol('claude')).toBe('anthropic');
    });
    it('kind=pi → pi-native', () => {
        expect(inferProtocol('pi')).toBe('pi-native');
    });
    it('kind=custom（历史全部为 Anthropic 兼容）→ anthropic', () => {
        expect(inferProtocol('custom')).toBe('anthropic');
    });
    it('kind=codex → undefined（引擎自有账号体系，无通用协议）', () => {
        expect(inferProtocol('codex')).toBeUndefined();
    });
});
```

**Step 2: 跑测试确认失败**

Run: `npx vitest run src/server/services/model-provider-types.test.ts`
Expected: FAIL — `inferProtocol` 不存在

**Step 3: 重写 model-provider-types.ts（完整代码）**

```ts
/**
 * @module model-provider-types
 * @description 模型供应商配置的类型定义与常量（服务端侧）
 *
 * API 契约类型单源自 `src/shared/model-provider-contract.ts`（前后端共享），
 * 本文件只保留服务端内部结构：磁盘记录（v2）、写入输入、文件根结构。
 */

export * from '../../shared/model-provider-contract.js';
import type {
    ModelEntry,
    ModelProviderKind,
    ModelProviderSource,
    ProviderProtocol,
} from '../../shared/model-provider-contract.js';

/**
 * 旧记录（无 protocol 字段）的协议推断。
 * 历史 custom 记录全部经 claude 引擎走 Anthropic 兼容端点，因此推断为 anthropic。
 */
export function inferProtocol(kind: ModelProviderKind): ProviderProtocol | undefined {
    switch (kind) {
        case 'claude':
        case 'custom':
            return 'anthropic';
        case 'pi':
            return 'pi-native';
        default:
            return undefined; // codex：引擎自有账号体系
    }
}

/**
 * 磁盘上的供应商记录（v2）。
 * 磁盘原始 JSON 可能仍是 v1（models 为 string[]），由 store.loadFile 归一化为本结构。
 * apiKey 在磁盘上为密文，内存中（读取出）为明文，序列化输出到 API 时被脱敏。
 */
export interface ModelProviderRecord {
    id: string;
    kind: ModelProviderKind;
    label: string;
    enabled: boolean;
    /** API 协议（v2；旧记录 load 时按 kind 推断回填，save 落盘） */
    protocol?: ProviderProtocol;
    apiKey?: string;
    baseUrl?: string;
    env?: Record<string, string>;
    /** 模型列表（v2 元数据；旧文件 string[] 由 store 归一化） */
    models: ModelEntry[];
    defaultModel?: string;
    source: ModelProviderSource;
    importedFrom?: string;
    importedAt?: string;
    updatedAt: string;
}

/** models.json 文件根结构。version=2 起启用 ModelEntry；load 兼容 version=1 */
export interface ModelProvidersFile {
    version: 1 | 2;
    providers: ModelProviderRecord[];
}

/**
 * 供应商可写输入（创建/更新时）。
 *
 * models / env 为可选：值为 undefined 表示「不修改该字段」，由 store.upsert 保留旧值，
 * 避免 API 部分更新误清空已有配置；创建时缺省分别回落为 [] / 不设置。
 * models 元素允许 string（快捷添加，只填模型名）或完整 ModelEntry。
 */
export type ModelProviderInput = Omit<ModelProviderRecord, 'models' | 'env' | 'updatedAt'> & {
    models?: Array<string | ModelEntry>;
    env?: Record<string, string>;
    updatedAt?: string;
};

/** 外部数据源标识 */
export type ExternalSourceId = 'claude' | 'codex' | 'pi';

/** 外部数据源检测结果 */
export interface ExternalSourceStatus {
    source: ExternalSourceId;
    label: string;
    available: boolean;
    paths: string[];
    providerCount?: number;
    error?: string;
}

/** 导入结果摘要 */
export interface ImportSummary {
    imported: string[];
    skipped: ExternalSourceId[];
    total: number;
}

/** 外部数据源导入优先级（高 → 低） */
export const IMPORT_PRIORITY: readonly ExternalSourceId[] = ['claude', 'codex', 'pi'];
```

注意：`SafeModelProviderRecord` 从本文件移除（现在来自 shared），`model-provider-store.ts` 顶部对它的本地定义同步删除（Task 3 处理 store，但类型 re-export 后编译立即受益）。

**Step 4: 修编译错误**

`model-provider-store.ts` 中 `import {SafeModelProviderRecord}` 的路径不变（re-export 生效）；但 store 里 `models: rec.models` 等对 `string[]` 的操作会报类型错——这是 Task 3 的工作，**本任务结束时预期存在编译错误**。为了让每个 commit 保持绿色，本任务与 Task 3 合并提交也可以接受；推荐做法：Task 2+3 一次 commit（见 Task 3 末尾）。

**Step 5: Commit（与 Task 3 合并）**

```bash
git add src/server/services/model-provider-types.ts src/server/services/model-provider-types.test.ts
# 不单独提交，等 Task 3 完成后一起提交（类型重构与消费方适配必须原子落地）
```

---

### Task 3：ModelProviderStore v2 归一化与脱敏

**Files:**
- Modify: `src/server/services/model-provider-store.ts`
- Test: `src/server/services/model-provider-store.test.ts`（追加用例）

**Step 1: 追加失败测试**

在 `model-provider-store.test.ts` 中追加（沿用现有测试的临时目录构造方式；若现有用例用 `new ModelProviderStore(tmpDir)` 则同款）：

```ts
describe('models.json v2 归一化', () => {
    it('v1 文件（models 为 string[]）load 后归一为 ModelEntry[]，protocol 按 kind 推断', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-mp-'));
        fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({
            version: 1,
            providers: [{
                id: 'deepseek', kind: 'pi', label: 'DeepSeek', enabled: true,
                models: ['deepseek-chat', 'deepseek-reasoner'], source: 'manual',
                updatedAt: '2026-01-01T00:00:00Z',
            }],
        }));
        const store = new ModelProviderStore(dir);
        const rec = store.get('deepseek')!;
        expect(rec.models).toEqual([{id: 'deepseek-chat'}, {id: 'deepseek-reasoner'}]);
        expect(rec.protocol).toBe('pi-native');
    });

    it('v2 记录带元数据：load 后字段保留', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-mp-'));
        fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({
            version: 2,
            providers: [{
                id: 'custom-1', kind: 'custom', label: '中转', enabled: true,
                protocol: 'anthropic', source: 'manual',
                updatedAt: '2026-01-01T00:00:00Z',
                models: [{id: 'claude-sonnet-4-5', contextWindow: 200000, pricing: {inputPerM: 3, outputPerM: 15}}],
            }],
        }));
        const store = new ModelProviderStore(dir);
        const rec = store.get('custom-1')!;
        expect(rec.models[0].contextWindow).toBe(200000);
        expect(rec.models[0].pricing?.outputPerM).toBe(15);
    });

    it('upsert 接受 string | ModelEntry 混合数组并归一化；save 落盘 version 2', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-mp-'));
        const store = new ModelProviderStore(dir);
        store.upsert({
            id: 'x', kind: 'custom', label: 'x', enabled: true, source: 'manual',
            models: ['legacy-name', {id: 'meta-name', contextWindow: 128000}],
        });
        const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf-8'));
        expect(onDisk.version).toBe(2);
        expect(onDisk.providers[0].models).toEqual([
            {id: 'legacy-name'},
            {id: 'meta-name', contextWindow: 128000},
        ]);
    });

    it('listSafe 返回 ModelEntry[] 且非法元数据被清洗（非法数字/对象丢弃）', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-mp-'));
        fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({
            version: 2,
            providers: [{
                id: 'dirty', kind: 'custom', label: 'd', enabled: true, source: 'manual',
                updatedAt: '2026-01-01T00:00:00Z',
                models: [
                    'ok-model',
                    {id: 'bad-num', contextWindow: 'not-a-number' as unknown as number},
                    {id: 'bad-pricing', pricing: {inputPerM: 'x' as unknown as number}},
                    'not-a-model',
                ],
            }],
        }));
        const store = new ModelProviderStore(dir);
        const safe = store.listSafe()[0];
        expect(safe.models).toEqual([{id: 'ok-model'}, {id: 'bad-num'}, {id: 'bad-pricing'}]);
    });
});
```

注意 import：文件顶部补 `import fs from 'fs'; import os from 'os'; import path from 'path';`（若已有则跳过）。

**Step 2: 跑测试确认失败**

Run: `npx vitest run src/server/services/model-provider-store.test.ts`
Expected: 新用例 FAIL（旧实现返回 string[]、无 protocol、save version 1）

**Step 3: 实现 store 归一化（对 model-provider-store.ts 的修改）**

3a. 文件头部 import 增加（其余不动）：

```ts
import type {ModelEntry, ModelPricing} from '../../shared/model-provider-contract.js';
```
（经 model-provider-types.js re-export 亦可：`import type {ModelEntry, ModelPricing} from './model-provider-types.js';`——用后者，避免多层路径。）

3b. 删除本文件内的 `export interface SafeModelProviderRecord {...}` 定义（已移到 shared），并删除 `maskApiKey` 之上的该接口块。`toSafeRecord` 保留，但改用 shared 的类型（import 路径从 `./model-provider-types.js` 来，天然可用）。

3c. 新增归一化工具函数（放在 `maskApiKey` 之后）：

```ts
/** 清洗单个定价对象：非数字字段归 0/丢弃 */
function normalizePricing(raw: unknown): ModelPricing | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const p = raw as Record<string, unknown>;
    const inputPerM = Number(p.inputPerM);
    const outputPerM = Number(p.outputPerM);
    if (!Number.isFinite(inputPerM) || !Number.isFinite(outputPerM)) return undefined;
    const pricing: ModelPricing = {inputPerM, outputPerM};
    const cacheRead = Number(p.cacheReadPerM);
    const cacheWrite = Number(p.cacheWritePerM);
    if (Number.isFinite(cacheRead)) pricing.cacheReadPerM = cacheRead;
    if (Number.isFinite(cacheWrite)) pricing.cacheWritePerM = cacheWrite;
    if (p.currency === 'USD' || p.currency === 'CNY') pricing.currency = p.currency;
    return pricing;
}

/** 归一化单个模型条目：string → {id}；对象 → 清洗保留合法字段；非法 → null */
export function normalizeModelEntry(raw: unknown): ModelEntry | null {
    if (typeof raw === 'string') return raw.trim() ? {id: raw.trim()} : null;
    if (!raw || typeof raw !== 'object') return null;
    const m = raw as Record<string, unknown>;
    if (typeof m.id !== 'string' || !m.id.trim()) return null;
    const entry: ModelEntry = {id: m.id.trim()};
    if (typeof m.label === 'string' && m.label.trim()) entry.label = m.label.trim();
    const cw = Number(m.contextWindow);
    if (Number.isFinite(cw) && cw > 0) entry.contextWindow = Math.floor(cw);
    const mt = Number(m.maxTokens);
    if (Number.isFinite(mt) && mt > 0) entry.maxTokens = Math.floor(mt);
    const pricing = normalizePricing(m.pricing);
    if (pricing) entry.pricing = pricing;
    if (m.capabilities && typeof m.capabilities === 'object') {
        const c = m.capabilities as Record<string, unknown>;
        const caps: ModelEntry['capabilities'] = {};
        if (c.vision === true) caps.vision = true;
        if (c.tools === true) caps.tools = true;
        if (c.thinking === true) caps.thinking = true;
        if (Object.keys(caps).length > 0) entry.capabilities = caps;
    }
    return entry;
}

/** 归一化整条磁盘记录（v1 string[] models / 缺失 protocol → 推断回填） */
function normalizeRecord(raw: Record<string, unknown>): ModelProviderRecord | null {
    if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
    const models = Array.isArray(raw.models)
        ? raw.models.map(normalizeModelEntry).filter((m): m is ModelEntry => m !== null)
        : [];
    const rec = {...raw} as unknown as ModelProviderRecord;
    rec.models = models;
    if (rec.protocol === undefined) {
        const inferred = inferProtocol(rec.kind);
        if (inferred) rec.protocol = inferred;
    }
    return rec;
}
```

（`import {inferProtocol}` 从 `./model-provider-types.js` 补进现有 import。）

3d. `loadFile()` 内解析后过归一化 + 剔除 null：

```ts
    private loadFile(): ModelProvidersFile {
        if (!fs.existsSync(this.file)) return {version: 2, providers: []};
        try {
            const parsed = JSON.parse(fs.readFileSync(this.file, 'utf-8')) as ModelProvidersFile;
            if (!parsed || !Array.isArray(parsed.providers)) return {version: 2, providers: []};
            const providers = parsed.providers
                .map((r) => normalizeRecord(r as unknown as Record<string, unknown>))
                .filter((r): r is ModelProviderRecord => r !== null);
            return {version: 2, providers};
        } catch {
            return {version: 2, providers: []};
        }
    }
```

3e. `saveFile()` 落 version 2：

```ts
    private saveFile(data: ModelProvidersFile): void {
        this.ensureDir();
        fs.writeFileSync(this.file, JSON.stringify({...data, version: 2}, null, 2), 'utf-8');
    }
```

3f. `upsert()` 中 `models` 归一化——把现有 `models: input.models !== undefined ? input.models : prev.models` 改为：

```ts
                models: input.models !== undefined
                    ? input.models.map(normalizeModelEntry).filter((m): m is ModelEntry => m !== null)
                    : prev.models,
```

创建分支的 `models: input.models ?? []` 同理改为归一化后的数组。

3g. `toSafeRecord` 无需改字段逻辑（`models: rec.models` 现在天然是 `ModelEntry[]`），追加 protocol 透传：

```ts
function toSafeRecord(rec: ModelProviderRecord): SafeModelProviderRecord {
    return {
        id: rec.id,
        kind: rec.kind,
        protocol: rec.protocol,
        label: rec.label,
        // ...（其余字段原样保留）
    };
}
```

**Step 4: 修复既有测试对 `models: string[]` 的断言**

Run: `npx vitest run src/server/services/model-provider-store.test.ts`
现有用例里凡是断言 `rec.models` 等于 `['a','b']` 的，改为 `[{id:'a'},{id:'b'}]`。逐个按失败信息修（预期 3-5 处）。

**Step 5: 全量测试 + 三端 tsc**

Run: `npx vitest run && npx tsc -p tsconfig.server.json --noEmit && npx tsc -p tsconfig.client.json --noEmit`
Expected: 全过（pi-provider.ts / claude-provider.ts 中消费 `rec.models` 的点——如 `rec.models?.[0]`、`detectAvailableModels` 合并自定义模型——需从 string 收窄为 ModelEntry，报错处统一改为 `rec.models.map(m => m.id)` 或 `rec.models[0]?.id`）

**Step 6: Commit（Task 2+3 合并）**

```bash
git add src/server/services/model-provider-types.ts src/server/services/model-provider-types.test.ts src/server/services/model-provider-store.ts src/server/services/model-provider-store.test.ts src/server/services/cli-providers/
git commit -m "feat(model-provider): models.json schema v2 (protocol + ModelEntry metadata, lazy migration)"
```

---

### Task 4：供应商预设表 `provider-presets.ts`（三用：表单预设/探测/元数据种子）

**Files:**
- Create: `src/server/services/provider-presets.ts`
- Modify: `src/server/services/cli-providers/pi-provider.ts`（PI_PROVIDER_ENV_KEYS 迁出）
- Test: `src/server/services/provider-presets.test.ts`

**Step 1: 写失败测试**

```ts
import {describe, expect, it} from 'vitest';
import {
    MODEL_METADATA_SEEDS,
    PI_PROVIDER_ENV_KEYS,
    PROVIDER_PRESETS,
    findPreset,
} from './provider-presets.js';

describe('PROVIDER_PRESETS', () => {
    it('覆盖 pi 探测端点表的全部供应商（id 一一对应）', () => {
        for (const p of PROVIDER_PRESETS) {
            expect(p.id).toBeTruthy();
            expect(p.label).toBeTruthy();
            expect(p.baseUrl).toMatch(/^https?:\/\//);
        }
        expect(PROVIDER_PRESETS.length).toBeGreaterThanOrEqual(18);
    });

    it('deepseek 预设：openai-compat 协议 + 建议 pi kind + env 键存在', () => {
        const ds = findPreset('deepseek')!;
        expect(ds.protocol).toBe('openai-compat');
        expect(ds.kind).toBe('pi');
        expect(PI_PROVIDER_ENV_KEYS['deepseek']).toBe('DEEPSEEK_API_KEY');
    });

    it('anthropic 预设：anthropic 协议 + 建议 claude kind', () => {
        const a = findPreset('anthropic')!;
        expect(a.protocol).toBe('anthropic');
        expect(a.kind).toBe('claude');
    });

    it('MODEL_METADATA_SEEDS 的每个条目都有 contextWindow', () => {
        for (const [id, meta] of Object.entries(MODEL_METADATA_SEEDS)) {
            expect(id).toBeTruthy();
            expect(Number.isFinite(meta.contextWindow)).toBe(true);
            expect(meta.contextWindow).toBeGreaterThan(0);
        }
    });
});
```

**Step 2: 跑测试确认失败**

Run: `npx vitest run src/server/services/provider-presets.test.ts`
Expected: FAIL — 模块不存在

**Step 3: 实现 provider-presets.ts（完整代码）**

```ts
/**
 * @module provider-presets
 * @description 供应商预设表 —— 三用共享数据源：
 * 1. 表单预设：前端「从预设新建」下拉（GET /api/model-providers/presets）
 * 2. 探测端点：连通性测试 / 模型拉取的 baseUrl+modelsPath+auth
 * 3. 模型元数据种子：拉取模型清单后按 id 合并 contextWindow/pricing（参考值，可编辑）
 *
 * 预设数据与 PI_PROVIDER_ENDPOINTS（pi 探测端点表）同源，扩展了协议与展示元数据。
 */

import {PI_PROVIDER_ENDPOINTS} from './cli-providers/pi-provider-endpoints.js';
import type {ModelEntry, ProviderPreset} from '../shared/model-provider-contract.js';

/**
 * 「模型供应商页」provider id → pi 认可的 API key 环境变量名。
 * （自 pi-provider.ts 迁出共享：presets 判断该供应商是否可经 pi 引擎执行；pi-provider 回 import。）
 * 仅映射帮助文档明示的变量；未列出的提供商走 pi 自身的 ~/.pi/agent/auth.json / OAuth。
 */
export const PI_PROVIDER_ENV_KEYS: Record<string, string> = {
    anthropic: 'ANTHROPIC_API_KEY',
    openai: 'OPENAI_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
    google: 'GEMINI_API_KEY',
    groq: 'GROQ_API_KEY',
    openrouter: 'OPENROUTER_API_KEY',
    xai: 'XAI_API_KEY',
    mistral: 'MISTRAL_API_KEY',
    fireworks: 'FIREWORKS_API_KEY',
    together: 'TOGETHER_API_KEY',
    cerebras: 'CEREBRAS_API_KEY',
    nvidia: 'NVIDIA_API_KEY',
    baseten: 'BASETEN_API_KEY',
    zai: 'ZAI_API_KEY',
    'zai-cn': 'ZAI_CODING_CN_API_KEY',
    minimax: 'MINIMAX_API_KEY',
    moonshot: 'MOONSHOT_API_KEY',
    kimi: 'KIMI_API_KEY',
    qwen: 'QWEN_TOKEN_PLAN_API_KEY',
    'qwen-cn': 'QWEN_TOKEN_PLAN_CN_API_KEY',
    xiaomi: 'XIAOMI_API_KEY',
    azure: 'AZURE_OPENAI_API_KEY',
    opencode: 'OPENCODE_API_KEY',
    cloudflare: 'CLOUDFLARE_API_KEY',
};

/** 预设展示元数据（id 与 PI_PROVIDER_ENDPOINTS 键对齐；未列出的端点表条目用默认推导） */
const PRESET_META: Record<string, Omit<ProviderPreset, 'id' | 'baseUrl'>> = {
    anthropic: {label: 'Anthropic Claude', protocol: 'anthropic', kind: 'claude', website: 'https://console.anthropic.com', note: '官方 API，原生 Anthropic 协议'},
    deepseek: {label: 'DeepSeek', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.deepseek.com', note: 'OpenAI 兼容端点，经 pi 引擎执行'},
    'zai-coding-cn': {label: '智谱 GLM（Coding 套餐）', protocol: 'openai-compat', kind: 'pi', website: 'https://bigmodel.cn', note: '智谱编程套餐端点'},
    zai: {label: '智谱 GLM（国际）', protocol: 'openai-compat', kind: 'pi', website: 'https://z.ai', note: 'Z.AI 国际端点'},
    openai: {label: 'OpenAI', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.openai.com', note: '官方 API'},
    moonshot: {label: 'Moonshot 月之暗面', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.moonshot.cn'},
    kimi: {label: 'Kimi', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.moonshot.cn', note: 'Moonshot 旗下 Kimi'},
    qwen: {label: '通义千问（百炼）', protocol: 'openai-compat', kind: 'pi', website: 'https://bailian.aliyun.com'},
    'qwen-cn': {label: '通义千问（百炼 CN）', protocol: 'openai-compat', kind: 'pi', website: 'https://bailian.aliyun.com'},
    minimax: {label: 'MiniMax', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.minimaxi.com'},
    xai: {label: 'xAI Grok', protocol: 'openai-compat', kind: 'pi', website: 'https://console.x.ai'},
    groq: {label: 'Groq', protocol: 'openai-compat', kind: 'pi', website: 'https://console.groq.com'},
    openrouter: {label: 'OpenRouter（聚合）', protocol: 'openai-compat', kind: 'pi', website: 'https://openrouter.ai', note: '聚合多家供应商的中转'},
    mistral: {label: 'Mistral', protocol: 'openai-compat', kind: 'pi', website: 'https://console.mistral.ai'},
    together: {label: 'Together AI', protocol: 'openai-compat', kind: 'pi', website: 'https://api.together.xyz'},
    fireworks: {label: 'Fireworks AI', protocol: 'openai-compat', kind: 'pi', website: 'https://fireworks.ai'},
    nvidia: {label: 'NVIDIA NIM', protocol: 'openai-compat', kind: 'pi', website: 'https://build.nvidia.com'},
};

/** 全量预设（由端点表推导，保证两表永不分叉） */
export const PROVIDER_PRESETS: ProviderPreset[] = Object.entries(PI_PROVIDER_ENDPOINTS).map(([id, ep]) => {
    const meta = PRESET_META[id];
    return {
        id,
        label: meta?.label ?? id,
        protocol: meta?.protocol ?? 'openai-compat',
        kind: meta?.kind ?? 'pi',
        baseUrl: ep.baseUrl,
        ...(meta?.website ? {website: meta.website} : {}),
        ...(meta?.note ? {note: meta.note} : {}),
    };
});

/** 按 id 查预设 */
export function findPreset(id: string): ProviderPreset | undefined {
    return PROVIDER_PRESETS.find((p) => p.id === id);
}

/**
 * 常用模型元数据种子（**参考值**，以各官网定价页为准；用户可在供应商页编辑覆盖）。
 * 用途：拉取模型清单后按 id 合并，让 contextWindow 指示与成本估算开箱可用。
 */
export const MODEL_METADATA_SEEDS: Record<string, Omit<ModelEntry, 'id'>> = {
    'claude-sonnet-4-5': {label: 'Claude Sonnet 4.5', contextWindow: 200000, maxTokens: 64000, capabilities: {vision: true, tools: true, thinking: true}, pricing: {inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75, currency: 'USD'}},
    'claude-opus-4-1': {label: 'Claude Opus 4.1', contextWindow: 200000, maxTokens: 32000, capabilities: {vision: true, tools: true, thinking: true}, pricing: {inputPerM: 15, outputPerM: 75, cacheReadPerM: 1.5, cacheWritePerM: 18.75, currency: 'USD'}},
    'claude-haiku-4-5': {label: 'Claude Haiku 4.5', contextWindow: 200000, maxTokens: 64000, capabilities: {vision: true, tools: true, thinking: true}, pricing: {inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25, currency: 'USD'}},
    'deepseek-chat': {label: 'DeepSeek Chat (V3)', contextWindow: 128000, maxTokens: 8192, capabilities: {tools: true}, pricing: {inputPerM: 0.27, outputPerM: 1.1, currency: 'USD'}},
    'deepseek-reasoner': {label: 'DeepSeek Reasoner (R1)', contextWindow: 128000, maxTokens: 65536, capabilities: {tools: true, thinking: true}, pricing: {inputPerM: 0.55, outputPerM: 2.19, currency: 'USD'}},
    'glm-4.6': {label: 'GLM-4.6', contextWindow: 200000, capabilities: {tools: true, thinking: true}, pricing: {inputPerM: 0.6, outputPerM: 2.2, currency: 'USD'}},
    'kimi-k2': {label: 'Kimi K2', contextWindow: 256000, capabilities: {tools: true}, pricing: {inputPerM: 0.6, outputPerM: 2.5, currency: 'USD'}},
    'qwen-max': {label: 'Qwen Max', contextWindow: 32768, capabilities: {tools: true}, pricing: {inputPerM: 1.2, outputPerM: 6, currency: 'USD'}},
    'qwen-plus': {label: 'Qwen Plus', contextWindow: 131072, capabilities: {tools: true}, pricing: {inputPerM: 0.4, outputPerM: 1.2, currency: 'CNY'}},
};

/** 按模型 id 查元数据种子（前缀匹配兜底：供应商端点可能返回 claude-sonnet-4-5-20250929 这类带日期变体） */
export function findModelSeed(modelId: string): Omit<ModelEntry, 'id'> | undefined {
    if (MODEL_METADATA_SEEDS[modelId]) return MODEL_METADATA_SEEDS[modelId];
    const hit = Object.keys(MODEL_METADATA_SEEDS).find((seedId) => modelId.startsWith(seedId));
    return hit ? MODEL_METADATA_SEEDS[hit] : undefined;
}
```

**Step 4: pi-provider.ts 的 PI_PROVIDER_ENV_KEYS 改为 import**

在 `pi-provider.ts` 中删除 385-415 行的本地 `const PI_PROVIDER_ENV_KEYS` 定义，改为：

```ts
import {PI_PROVIDER_ENV_KEYS} from '../provider-presets.js';
```

（文件内两处使用点 1131/1140 行不变。）

**Step 5: 跑测试**

Run: `npx vitest run src/server/services/provider-presets.test.ts src/server/services/cli-providers/pi-provider.test.ts`
Expected: PASS

**Step 6: Commit**

```bash
git add src/server/services/provider-presets.ts src/server/services/provider-presets.test.ts src/server/services/cli-providers/pi-provider.ts
git commit -m "feat(model-provider): provider presets table (form preset + probe + model metadata seeds)"
```

---

### Task 5：路由层——GET /presets + 写入协议/元数据 + 拉取时合并种子

**Files:**
- Modify: `src/server/routes/model-providers.ts`
- Test: 无新增路由层测试（现有测试策略路由层不覆盖；行为经 store 测试保证）

**Step 1: normalizeRecordInput 增加 protocol 与 ModelEntry 归一化**

在 `normalizeRecordInput` 中 `label` 定义之后、`record` 构造之前插入：

```ts
    // protocol：显式传入时校验，缺省按 kind 推断（旧客户端兼容）
    const VALID_PROTOCOLS = ['anthropic', 'openai-compat', 'pi-native'] as const;
    let protocol: ModelProviderRecord['protocol'];
    if (body.protocol === undefined || body.protocol === null) {
        protocol = inferProtocol(kind as ModelProviderInput['kind']);
    } else if (typeof body.protocol === 'string' && (VALID_PROTOCOLS as readonly string[]).includes(body.protocol)) {
        protocol = body.protocol as ModelProviderRecord['protocol'];
    } else {
        return {error: `protocol must be one of: ${VALID_PROTOCOLS.join(', ')}`};
    }
```

`record` 对象中追加 `...(protocol ? {protocol} : {})`，`models` 字段保持透传（`Array.isArray(body.models) ? body.models.filter(...) : undefined` 改为只过滤 null/对象/string——直接透传给 store 归一化即可，把现有的 `.filter((m): m is string => ...)` 删掉）。

**Step 2: 新增 GET /presets**

在 `router.get('/', ...)` 之后：

```ts
    // GET /presets - 供应商预设（表单「从预设新建」用；无任何密钥）
    router.get('/presets', (_req, res) => {
        try {
            res.json({presets: PROVIDER_PRESETS, modelSeeds: MODEL_METADATA_SEEDS});
        } catch (err) {
            res.status(500).json({code: 'PRESET_LIST_ERROR', message: getErrorMessage(err)});
        }
    });
```

**Step 3: /models/fetch 响应合并元数据种子**

在 `res.json({models: [...new Set(models)].sort(), ...})` 处改为：

```ts
            const unique = [...new Set(models)].sort();
            // 合并元数据种子（contextWindow/pricing 参考值，前端渲染能力徽章与预估成本）
            const modelsWithMeta: ModelEntry[] = unique.map((id) => {
                const seed = findModelSeed(id);
                return seed ? {id, ...seed} : {id};
            });
            res.json({models: modelsWithMeta, endpoint: `${base}${modelsPath}`});
```

（import 补 `PROVIDER_PRESETS, MODEL_METADATA_SEEDS, findModelSeed` from provider-presets.js，`ModelEntry` from shared contract。注意：该响应的 `models` 字段类型从 string[] 变为 ModelEntry[]，前端 Task 6 同步适配——**本任务完成后前端会类型不匹配，与 Task 6 一起 commit**。）

**Step 4: Commit（与 Task 6 合并）**

---

### Task 6：前端类型单源化 + 供应商页预设/协议/模型元数据编辑

**Files:**
- Rewrite: `src/client/types/model-provider-types.ts`（改为 re-export shared + 前端响应类型）
- Create: `src/client/pages/settings/model-providers/PresetPicker.tsx`
- Create: `src/client/pages/settings/model-providers/ModelMetaEditor.tsx`
- Modify: `src/client/pages/ModelProvidersPage.tsx`
- Modify: `src/client/locales/zh.json` / `en.json`（modelProviders 分组补文案）

**Step 1: 重写 src/client/types/model-provider-types.ts**

```ts
/**
 * @description 模型供应商前端类型 —— 单源自共享契约。
 * 服务端响应类型在此补充；契约类型不再手写第二份。
 */
export * from '../../../shared/model-provider-contract';
import type {ModelEntry, ProviderPreset, SafeModelProviderRecord} from '../../../shared/model-provider-contract';

export interface ModelProvidersListResponse {
    providers: SafeModelProviderRecord[];
    file: string;
}

export interface PresetsListResponse {
    presets: ProviderPreset[];
    modelSeeds: Record<string, Omit<ModelEntry, 'id'>>;
}

/** POST /model-providers/models/fetch 响应（v2：models 带元数据种子） */
export interface ModelsFetchResponse {
    models: ModelEntry[];
    endpoint: string;
}

export interface UpsertResponse {
    success: boolean;
    provider: SafeModelProviderRecord;
}
```

**Step 2: PresetPicker 组件（完整代码）**

```tsx
/**
 * @description 供应商预设选择器：从预设表新建记录时用。
 * 选择后回调 preset，父组件负责把 kind/label/baseUrl 预填进表单。
 */
import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {ChevronDown, Sparkles} from 'lucide-react';
import {apiGet} from '../../../api';
import {cn} from '../../../lib/utils';
import type {ProviderPreset, PresetsListResponse} from '../../../types/model-provider-types';

export function PresetPicker({onPick}: {onPick: (preset: ProviderPreset) => void}) {
    const {t} = useTranslation();
    const [presets, setPresets] = useState<ProviderPreset[]>([]);
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open || presets.length > 0) return;
        apiGet<PresetsListResponse>('/model-providers/presets')
            .then((d) => setPresets(d.presets ?? []))
            .catch(() => setPresets([]));
    }, [open, presets.length]);

    useEffect(() => {
        if (!open) return;
        const handler = (e: MouseEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [open]);

    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
            >
                <Sparkles className="h-3.5 w-3.5"/>
                {t('modelProviders.presetPicker')}
                <ChevronDown className="h-3 w-3"/>
            </button>
            {open && (
                <div
                    className="absolute z-50 mt-1 max-h-72 w-72 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg">
                    {presets.length === 0 && (
                        <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('modelProviders.presetEmpty')}</p>
                    )}
                    {presets.map((p) => (
                        <button
                            key={p.id}
                            type="button"
                            onClick={() => {
                                setOpen(false);
                                onPick(p);
                            }}
                            className={cn(
                                'flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent',
                            )}
                        >
                            <span className="flex items-center gap-1.5 text-xs font-medium">
                                {p.label}
                                <span className="rounded-full border border-border/60 px-1.5 text-[10px] font-mono text-muted-foreground">
                                    {p.protocol}
                                </span>
                            </span>
                            <span className="truncate font-mono text-[10px] text-muted-foreground/70">{p.baseUrl}</span>
                            {p.note && <span className="text-[10px] text-muted-foreground/60">{p.note}</span>}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
```

**Step 3: ModelMetaEditor 组件（完整代码）**

```tsx
/**
 * @description 单个模型的元数据编辑器（contextWindow / 定价 / 能力标签）。
 * 全部可选字段：留空 = 不落盘。展示于已选模型 chip 的展开区。
 */
import {useTranslation} from 'react-i18next';
import {Wand2} from 'lucide-react';
import {Input} from '../../../components/ui/input';
import {cn} from '../../../lib/utils';
import type {ModelEntry} from '../../../types/model-provider-types';

export interface ModelMetaDraft {
    id: string;
    contextWindow: string;
    inputPerM: string;
    outputPerM: string;
}

export function entryToDraft(entry: ModelEntry): ModelMetaDraft {
    return {
        id: entry.id,
        contextWindow: entry.contextWindow?.toString() ?? '',
        inputPerM: entry.pricing?.inputPerM?.toString() ?? '',
        outputPerM: entry.pricing?.outputPerM?.toString() ?? '',
    };
}

/** draft → ModelEntry（空串字段丢弃；非法数字由服务端 normalizeModelEntry 清洗兜底） */
export function draftToEntry(draft: ModelMetaDraft): ModelEntry {
    const entry: ModelEntry = {id: draft.id};
    const cw = Number(draft.contextWindow);
    if (draft.contextWindow && Number.isFinite(cw)) entry.contextWindow = cw;
    const inM = Number(draft.inputPerM);
    const outM = Number(draft.outputPerM);
    if (draft.inputPerM && draft.outputPerM && Number.isFinite(inM) && Number.isFinite(outM)) {
        entry.pricing = {inputPerM: inM, outputPerM: outM};
    }
    return entry;
}

export function ModelMetaEditor({
    draft,
    onChange,
    hasSeed,
}: {
    draft: ModelMetaDraft;
    onChange: (next: ModelMetaDraft) => void;
    /** 有元数据种子时展示「带入参考值」按钮 */
    hasSeed?: boolean;
    onApplySeed?: () => void;
}) {
    const {t} = useTranslation();
    const set = (patch: Partial<ModelMetaDraft>) => onChange({...draft, ...patch});
    return (
        <div className="mt-1.5 space-y-1.5 rounded-lg border border-border/50 bg-muted/20 p-2">
            {hasSeed && (
                <p className="text-[10px] text-muted-foreground/60">
                    {t('modelProviders.metaSeedHint')}
                </p>
            )}
            <div className="grid grid-cols-3 gap-2">
                <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
                    {t('modelProviders.metaContextWindow')}
                    <Input
                        value={draft.contextWindow}
                        onChange={(e) => set({contextWindow: e.target.value})}
                        placeholder="200000"
                        className="h-7 font-mono text-xs"
                        inputMode="numeric"
                    />
                </label>
                <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
                    {t('modelProviders.metaInputPrice')}
                    <Input
                        value={draft.inputPerM}
                        onChange={(e) => set({inputPerM: e.target.value})}
                        placeholder="3"
                        className="h-7 font-mono text-xs"
                        inputMode="decimal"
                    />
                </label>
                <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
                    {t('modelProviders.metaOutputPrice')}
                    <Input
                        value={draft.outputPerM}
                        onChange={(e) => set({outputPerM: e.target.value})}
                        placeholder="15"
                        className="h-7 font-mono text-xs"
                        inputMode="decimal"
                    />
                </label>
            </div>
            <p className="text-[10px] text-muted-foreground/50">{t('modelProviders.metaPriceUnit')}</p>
        </div>
    );
}
```

**Step 4: ModelProvidersPage 植入（精确改动点）**

4a. 表单状态 `emptyForm()` 增加 `protocol: '' as string` 与 `modelMeta: {} as Record<string, ModelMetaDraft>`；`startEdit` 时从 `provider.models`（现在是 ModelEntry[]）构建 draft：

```ts
        setForm({
            ...现有字段,
            protocol: provider.protocol ?? '',
            modelMeta: Object.fromEntries(
                (provider.models ?? []).map((m) => [m.id, entryToDraft(m)]),
            ),
        });
```

4b. `models` 文本区逻辑保持兼容：`modelsList` 改为 `Object.keys(form.modelMeta)`（chip 数据源切换），`addModel` 同时 `setField('modelMeta', {...form.modelMeta, [id]: entryToDraft({id})})`（若拉取响应里带种子则直接用响应的 ModelEntry），`removeModel` 删除对应 draft。

4c. `handleSave` 的 payload：

```ts
                protocol: form.protocol.trim() || undefined,
                models: Object.values(form.modelMeta).map(draftToEntry),
```

4d. 「基础信息」分区标题行右侧挂 `<PresetPicker onPick={applyPreset} />`（新增模式下显示；编辑模式隐藏）：

```ts
    const applyPreset = (preset: ProviderPreset) => {
        setField('kind', preset.kind);
        setField('protocol', preset.protocol);
        setField('baseUrl', preset.baseUrl);
        if (!form.label.trim()) setField('label', preset.label);
        // pi 预设的记录 id 规约：pi:<provider>
        if (preset.kind === 'pi' && creating) setField('id', `pi:${preset.id}`);
    };
```

4e. `fetchModels` 的响应类型改 `ModelsFetchResponse`，候选 chip 点击 addModel 时若 `resp.models` 里有该 id 的种子元数据，直接进 draft（带 contextWindow/pricing）。

4f. 模型 chip 下方挂 `<ModelMetaEditor draft={form.modelMeta[m]} onChange={(next) => setField('modelMeta', {...form.modelMeta, [m]: next})} hasSeed={!!seedOf(m)} />`（每个 chip 一个可折叠编辑器；默认收起，点击 chip 的「元数据」图标展开）。

4g. 列表卡片徽标行加协议徽标：

```tsx
                                            {provider.protocol && (
                                                <Badge variant="outline" className="text-[10px]">{provider.protocol}</Badge>
                                            )}
```

4h. `startEdit` 里原 `models: (provider.models ?? []).join('\n')` 删除（改用 modelMeta）。

**Step 5: locale 文案（zh.json 的 modelProviders 分组追加）**

```json
  "presetPicker": "从预设新建",
  "presetEmpty": "预设加载失败或为空",
  "metaSeedHint": "已带入参考元数据（以官网为准，可修改）",
  "metaContextWindow": "上下文窗口 (tokens)",
  "metaInputPrice": "输入价 ($/M tokens)",
  "metaOutputPrice": "输出价 ($/M tokens)",
  "metaPriceUnit": "定价用于成本估算；留空则不参与计算",
  "protocolLabel": "API 协议"
```

en.json 对应英文（Preset / Context window / Input price 等）。

**Step 6: 验证**

Run: `npx tsc -p tsconfig.client.json --noEmit && npx vitest run && pnpm build:frontend`
Expected: tsc 0 error；vite build 成功

**Step 7: Commit（Task 5+6 合并）**

```bash
git add src/server/routes/model-providers.ts src/client/types/model-provider-types.ts src/client/pages/ModelProvidersPage.tsx src/client/pages/settings/model-providers/ src/client/locales/
git commit -m "feat(model-provider): preset picker + protocol field + model metadata editor (FE/BE contract single-source)"
```

---

## Phase B：场景路由（main / light 两档）

### Task 7：config schema 增加 routing + 校验 + 写入端点

**Files:**
- Modify: `src/server/services/config-service.ts`（AppConfig + validateConfig + 默认值不动）
- Modify: `src/server/routes/system.ts`（PUT /model-config 接受 routing）
- Test: `src/server/services/config-service.test.ts`（追加用例）

**Step 1: 追加失败测试**

```ts
describe('cliProvider.routing 校验', () => {
    it('合法：main/light 为字符串', () => {
        const errors = validateConfig({cliProvider: {routing: {main: 'claude', light: 'pi'}}});
        expect(errors.filter((e) => e.field.startsWith('cliProvider.routing'))).toEqual([]);
    });
    it('非法：light 非字符串报错', () => {
        const errors = validateConfig({cliProvider: {routing: {light: 123 as unknown as string}}});
        expect(errors.some((e) => e.field === 'cliProvider.routing.light')).toBe(true);
    });
});
```

**Step 2: 跑测试确认失败**

Run: `npx vitest run src/server/services/config-service.test.ts`
Expected: FAIL — routing 未校验（当前被忽略或整体误报）

**Step 3: AppConfig 类型扩展（cliProvider 块内、permissionMode 之后）**

```ts
        /**
         * 场景路由（两档）：主力场景（计划/执行/agent）与轻量场景（prompt 优化、
         * 需求拉取摘要等）可各指向一个 Provider。取值域与 active 相同：
         * 内置引擎 id（claude/codex/pi）或 models.json 中 kind='custom' 的记录 id。
         * main 缺省回落 active；light 缺省回落 main。
         */
        routing?: {
            main?: string;
            light?: string;
        };
```

**Step 4: validateConfig 的 cliProvider 块内追加**

```ts
            // routing 校验：两档均须为非空字符串
            const routing = (obj.cliProvider as Record<string, unknown>).routing;
            if (routing !== undefined) {
                if (typeof routing !== 'object' || routing === null || Array.isArray(routing)) {
                    errors.push({field: 'cliProvider.routing', message: 'routing must be an object'});
                } else {
                    for (const key of ['main', 'light'] as const) {
                        const v = (routing as Record<string, unknown>)[key];
                        if (v !== undefined && (typeof v !== 'string' || !v.trim())) {
                            errors.push({field: `cliProvider.routing.${key}`, message: `${key} must be a non-empty string`});
                        }
                    }
                }
            }
```

**Step 5: system.ts PUT /model-config 接受 routing**

body 类型加 `routing?: {main?: string; light?: string}`；`isKnownProvider` 复用（main/light 都走同一合法性检查）；归一化与落盘：

```ts
            // 场景路由：两档均为可选，值须是合法 provider（内置 id 或启用的 custom 记录）
            let routing: {main?: string; light?: string} | undefined;
            if (body.routing !== undefined) {
                if (typeof body.routing !== 'object' || body.routing === null) {
                    res.status(400).json({code: 'INVALID_MODEL_CONFIG', message: 'routing must be an object'});
                    return;
                }
                const r = body.routing as {main?: unknown; light?: unknown};
                const main = typeof r.main === 'string' && r.main ? r.main : undefined;
                const light = typeof r.light === 'string' && r.light ? r.light : undefined;
                if (main && !isKnownProvider(main)) {
                    res.status(400).json({code: 'INVALID_MODEL_CONFIG', message: `routing.main: unknown provider "${main}"`});
                    return;
                }
                if (light && !isKnownProvider(light)) {
                    res.status(400).json({code: 'INVALID_MODEL_CONFIG', message: `routing.light: unknown provider "${light}"`});
                    return;
                }
                routing = {main, light};
            }
```

落盘合并（config.cliProvider 构造处）追加 `...(routing !== undefined ? {routing} : {})`；**routing 变更后失效 Facade 的轻量缓存**：

```ts
            if (routing && JSON.stringify(routing) !== JSON.stringify(prevRouting)) {
                cliRunnerService.resetScenarioProviders();
            }
```

（`prevRouting` = 保存前 `config.cliProvider?.routing`。）

**Step 6: 跑测试 + Commit**

Run: `npx vitest run src/server/services/config-service.test.ts && npx tsc -p tsconfig.server.json --noEmit`
（cliRunnerService.resetScenarioProviders 在 Task 8 实现前 tsc 会报错——**本任务与 Task 8 合并 commit**）

---

### Task 8：CLIRunnerService 场景解析（light Provider 惰性实例）

**Files:**
- Modify: `src/server/services/cli-runner-service.ts`
- Test: `src/server/services/cli-runner-service.test.ts`（追加用例）

**Step 1: 追加失败测试（注入 fake ConfigService 不可行时，用环境隔离——参考现有测试对 ModelProviderStore 的临时目录做法）**

```ts
describe('场景路由解析', () => {
    it('resolveRouting：未配置 → main/light 均回落 active', () => {
        const svc = new CLIRunnerService('claude');
        expect(svc.resolveRouting()).toEqual({main: 'claude', light: 'claude'});
    });
    // 配置了 routing.light 指向 custom 记录的用例：临时目录写 models.json + config.json，
    // 断言 resolveRouting().light === 记录 id；记录被删后回落 main
});
```

（现有测试文件里已有 CLIRunnerService 的构造与临时目录基建，沿用。）

**Step 2: 跑测试确认失败**

Run: `npx vitest run src/server/services/cli-runner-service.test.ts`

**Step 3: 实现（cli-runner-service.ts）**

3a. `CLIRunnerOptions` 增加字段：

```ts
    /** 场景路由：light=轻量调用（prompt 优化/需求拉取摘要），走 routing.light 配置的 Provider */
    scenario?: 'main' | 'light';
```

3b. 类字段 + 公开方法（放在 `getActiveEngineId` 附近）：

```ts
    /** 轻量场景的 Provider 缓存（null=未初始化或与 main 相同） */
    private lightProvider: CLIProvider | null = null;
    /** 轻量缓存对应的 provider id（配置变更检测） */
    private lightProviderId: string | null = null;

    /**
     * 解析当前配置的场景路由（公开供测试与诊断）。
     * main 缺省回落 active；light 缺省或指向已删除/禁用记录时回落 main。
     */
    resolveRouting(): {main: string; light: string} {
        const active = this.activeProviderId;
        let main = active;
        let light = active;
        try {
            const routing = new ConfigService().load().cliProvider?.routing;
            if (routing?.main && isBuiltinOrValidCustom(routing.main)) main = routing.main;
            if (routing?.light && isBuiltinOrValidCustom(routing.light)) light = routing.light;
        } catch { /* 配置读取失败：全部回落 active */ }
        return {main, light};
    }

    /** 路由配置变更后调用（PUT /model-config）：释放轻量 Provider 缓存，下次按新配置重建 */
    resetScenarioProviders(): void {
        this.lightProvider = null;
        this.lightProviderId = null;
    }
```

模块级 helper（`readCustomRecord` 旁）：

```ts
/** 内置 id 或存在且启用的 custom 记录 */
function isBuiltinOrValidCustom(id: string): boolean {
    if (isBuiltinProviderId(id)) return true;
    const rec = readCustomRecord(id);
    return !!rec && rec.enabled !== false;
}
```

3c. 获取轻量 Provider（惰性，`runBridge` 与外部共用）：

```ts
    /** 解析场景对应的 Provider 实例：main=当前 Provider；light=按 routing.light 惰性创建独立实例 */
    private resolveProviderFor(scenario: 'main' | 'light' | undefined): CLIProvider {
        if (scenario !== 'light') return this.provider;
        const lightId = this.resolveRouting().light;
        if (lightId === this.activeProviderId) return this.provider;
        if (this.lightProvider && this.lightProviderId === lightId) return this.lightProvider;
        // 重建：routing 变更或首次使用
        void this.lightProvider?.dispose().catch(() => undefined);
        const next = createConfiguredProviderFor(lightId);
        this.lightProvider = next;
        this.lightProviderId = lightId;
        return next;
    }
```

`createConfiguredProviderFor(id)`：现有 `createConfiguredProvider` 的参数化版本（现有无参版改为 `createConfiguredProviderFor(readActiveId())` 的薄包装，所有既有调用点不变）：

```ts
/** 按指定 provider id 创建独立实例（多任务并行 / light 场景缓存用），调用方自管生命周期 */
export function createConfiguredProviderFor(providerId: string): CLIProvider {
    if (isBuiltinProviderId(providerId)) {
        return createProvider(providerId) ?? createProvider(DEFAULT_PROVIDER_ID)!;
    }
    const engine = createProvider(CUSTOM_MODEL_ENGINE_ID) ?? getProvider(CUSTOM_MODEL_ENGINE_ID)!;
    const rec = readCustomRecord(providerId);
    if (rec) {
        engine.setModelRecord?.({
            baseUrl: rec.baseUrl,
            apiKey: rec.apiKey,
            defaultModel: rec.defaultModel,
        });
    }
    return engine;
}
```

3d. `runBridge` 改造——开头解析 Provider 与模型配置的 key 从 `this.activeProviderId` 换成场景解析结果：

```ts
        const scenario = options?.scenario;
        const provider = this.resolveProviderFor(scenario);
        const isLightScenario = scenario === 'light';
        // 模型配置读取的 provider id：light 场景用 routing.light（引擎 id 归一同现有逻辑）
        const scenarioRecordId = isLightScenario ? this.resolveRouting().light : this.activeProviderId;
        const modelRecordId = isBuiltinProviderId(scenarioRecordId) ? null : scenarioRecordId;
        const engineId = modelRecordId ?? scenarioRecordId;
```

后续 `const settings = config.cliProvider?.models?.[engineId] ?? {}`、`this.modelRecordId` 的 custom 分支改用 `modelRecordId`，`this.provider.run` → `provider.run`，`caps` 从 `provider.capabilities` 取。**其余逻辑（能力门控、权限模式、调用方覆盖优先级）原样保留**。

`dispose()` 追加轻量实例清理：

```ts
    async dispose(): Promise<void> {
        await this.provider.dispose();
        if (this.lightProvider) {
            await this.lightProvider.dispose().catch(() => undefined);
            this.resetScenarioProviders();
        }
    }
```

**Step 4: 跑测试 + 全量验证**

Run: `npx vitest run src/server/services/cli-runner-service.test.ts && npx vitest run && npx tsc -p tsconfig.server.json --noEmit`

**Step 5: Commit（Task 7+8 合并）**

```bash
git add src/server/services/cli-runner-service.ts src/server/services/cli-runner-service.test.ts src/server/services/config-service.ts src/server/services/config-service.test.ts src/server/routes/system.ts
git commit -m "feat(model-provider): scenario routing (main/light) with lazy light provider instance"
```

---

### Task 9：轻量调用点接入 + 前端路由配置 UI

**Files:**
- Modify: `src/server/routes/prompts.ts:94`（runBridge 调用加 `scenario: 'light'`）
- Modify: `src/server/services/requirement-agent-fetch.ts:325`（同上）
- Modify: `src/client/components/ModelConfigModal.tsx`
- Modify: `src/client/stores/app-store.ts`（modelConfig 状态扩展 routing）
- Modify: `src/client/locales/zh.json` / `en.json`

**Step 1: 两个服务端调用点**

`prompts.ts` 的 `cliRunnerService.runBridge(...)` options 对象追加一行：

```ts
                        scenario: 'light',
```

`requirement-agent-fetch.ts:325` 同理（该文件 480 行有 `runBridge` 最小接口定义 `CliRunnerLike`——**接口同步加 `scenario?: 'main' | 'light'` 可选字段**，测试注入的 fake 不受影响）。

**Step 2: app-store 扩展**

`cliProvider` 状态结构中 modelConfig 旁增加 `routing?: {main?: string; light?: string}`；`fetchModelConfig`（从 `GET /system/model-config` 或现有响应读取，`saveModelConfig` 提交体带上 routing 字段——跟随现有 saveModelConfig 的实现方式，把 routing 并入 POST body.routing）。

**Step 3: ModelConfigModal 增加路由分区**

在模型选择区之后新增「场景路由」分区（两个下拉：主力场景 / 轻量场景，选项 = 引擎列表 + custom 记录 + 「跟随主力」占位项）：

```tsx
{/* ── 场景路由：轻量调用可指向更便宜的 Provider ── */}
<section className="space-y-3">
    <div>
        <h4 className="text-sm font-medium">{t('modelConfig.routingTitle')}</h4>
        <p className="text-xs text-muted-foreground mt-0.5">{t('modelConfig.routingHint')}</p>
    </div>
    <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            {t('modelConfig.routingMain')}
            <select value={routing.main ?? ''} onChange={(e) => setRouting({main: e.target.value || undefined})} className="...">
                <option value="">{t('modelConfig.routingFollowActive')}</option>
                {/* providerCatalog 选项 */}
            </select>
        </label>
        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            {t('modelConfig.routingLight')}
            <select value={routing.light ?? ''} onChange={(e) => setRouting({light: e.target.value || undefined})} className="...">
                <option value="">{t('modelConfig.routingFollowMain')}</option>
            </select>
        </label>
    </div>
    <p className="text-[11px] text-muted-foreground/70">{t('modelConfig.routingLightExamples')}</p>
</section>
```

locale 文案（zh）：

```json
  "routingTitle": "场景路由",
  "routingHint": "主力场景（计划/执行/agent）与轻量场景（Prompt 优化、需求摘要）可各用一个 Provider",
  "routingMain": "主力场景",
  "routingLight": "轻量场景",
  "routingFollowActive": "跟随当前引擎",
  "routingFollowMain": "跟随主力",
  "routingLightExamples": "轻量调用：Prompt 优化、需求拉取摘要。指向便宜模型可显著降成本"
```

**Step 4: 验证 + Commit**

Run: `npx vitest run && npx tsc -p tsconfig.server.json --noEmit && npx tsc -p tsconfig.client.json --noEmit && pnpm build:frontend`

```bash
git add src/server/routes/prompts.ts src/server/services/requirement-agent-fetch.ts src/client/components/ModelConfigModal.tsx src/client/stores/app-store.ts src/client/locales/
git commit -m "feat(model-provider): wire light scenario to prompts/requirement-fetch + routing UI"
```

---

## Phase C：用量/成本闭环

### Task 10：LlmUsage 类型贯通 + claude 链路原始 token 上报

**Files:**
- Modify: `src/server/services/cli-providers/types.ts`（CLIProviderResult.usage + CLIProviderResult 类型）
- Modify: `src/bridge/claude-bridge.mjs`（agent.usage 带原始 token 字段）
- Modify: `src/server/services/cli-providers/claude-provider.ts:698`（透传原始字段）
- Test: 现有 claude-provider.test.ts 追加通知解析用例

**Step 1: types.ts 扩展**

```ts
import type {LlmUsage} from '../../../shared/model-provider-contract.js';

export interface CLIProviderResult {
    // ...现有字段不动
    /** 本次运行的模型用量（尽力报告：引擎未提供则缺省） */
    usage?: LlmUsage;
}
```

**Step 2: bridge 上报原始 token（claude-bridge.mjs:269-276）**

```js
            const u = msg.message?.usage;
            if (u && typeof u.input_tokens === 'number') {
                notify('agent.usage', {
                    sessionId,
                    usedTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
                    contextWindow: claudeContextWindow(options?.model),
                    // 原始 token 拆分（v2 用量/成本闭环；outputTokens 取 assistant 侧真实输出）
                    inputTokens: u.input_tokens || 0,
                    outputTokens: typeof u.output_tokens === 'number' ? u.output_tokens : 0,
                    cacheReadTokens: u.cache_read_input_tokens || 0,
                    cacheWriteTokens: u.cache_creation_input_tokens || 0,
                });
            }
```

**Step 3: claude-provider.ts 透传（case 'agent.usage'）**

```ts
            case 'agent.usage':
                if (typeof params?.usedTokens === 'number' && params.usedTokens > 0) {
                    req.onOutput?.('', {
                        type: 'usage',
                        usedTokens: params.usedTokens,
                        contextWindow: typeof params?.contextWindow === 'number' ? params.contextWindow : 0,
                        // 原始 token 字段（v2：成本闭环。缺省字段不注入）
                        ...(typeof params?.inputTokens === 'number' ? {inputTokens: params.inputTokens} : {}),
                        ...(typeof params?.outputTokens === 'number' ? {outputTokens: params.outputTokens} : {}),
                        ...(typeof params?.cacheReadTokens === 'number' ? {cacheReadTokens: params.cacheReadTokens} : {}),
                        ...(typeof params?.cacheWriteTokens === 'number' ? {cacheWriteTokens: params.cacheWriteTokens} : {}),
                    });
                }
                break;
```

（`run()` 的 result usage 组装：claude 引擎在 result 兜底处若引擎最终消息有 usage 可补 `result.usage`——**YAGNI：跳过**，用量累计完全走 meta 流式通道，见 Task 11。）

**Step 4: 测试 + Commit**

Run: `npx vitest run src/server/services/cli-providers/claude-provider.test.ts && npx tsc -p tsconfig.server.json --noEmit`

```bash
git add src/server/services/cli-providers/types.ts src/bridge/claude-bridge.mjs src/server/services/cli-providers/claude-provider.ts
git commit -m "feat(usage): raw token fields through claude bridge pipeline"
```

---

### Task 11：agent-execution 用量累计 + 成本估算

**Files:**
- Create: `src/server/services/usage-cost.ts`
- Test: `src/server/services/usage-cost.test.ts`
- Modify: `src/client/types/agent-types.ts`（AgentExecution.tokenUsage）
- Modify: `src/server/services/agent-execution-store.ts`（addTokenUsage）
- Modify: `src/server/services/agent-coordinator.ts:398`（累计 wiring）
- Modify: `src/server/routes/agent-execution.ts`（响应含 tokenUsage——若 get 已全量返回执行记录则无需改）

**Step 1: usage-cost.test.ts（失败测试）**

```ts
import {describe, expect, it} from 'vitest';
import {estimateCostUsd} from './usage-cost.js';

describe('estimateCostUsd', () => {
    it('按定价计算输入+输出成本（$3/M in, $15/M out）', () => {
        const cost = estimateCostUsd(
            {id: 'm', pricing: {inputPerM: 3, outputPerM: 15}},
            {inputTokens: 1_000_000, outputTokens: 200_000},
        );
        expect(cost).toBeCloseTo(6, 4); // 3 + 15*0.2
    });
    it('缓存 token 只在配置了单价时计费', () => {
        const cost = estimateCostUsd(
            {id: 'm', pricing: {inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3}},
            {inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000},
        );
        expect(cost).toBeCloseTo(0.3, 4);
    });
    it('无定价返回 undefined；CNY 货币忽略（仅 USD 计）', () => {
        expect(estimateCostUsd({id: 'm'}, {inputTokens: 100})).toBeUndefined();
        expect(estimateCostUsd({id: 'm', pricing: {inputPerM: 1, outputPerM: 1, currency: 'CNY'}}, {inputTokens: 1})).toBeUndefined();
    });
});
```

**Step 2: 实现 usage-cost.ts**

```ts
/**
 * @module usage-cost
 * @description 用量成本估算（纯函数，无副作用）。
 * 只处理 USD 定价；CNY 计价记录不参与估算（返回 undefined），避免汇率换算引入误差。
 */
import type {LlmUsage, ModelEntry} from '../shared/model-provider-contract.js';

/** 估算单次用量成本（USD）。无定价 / CNY 计价 / 无 token 数据 → undefined */
export function estimateCostUsd(entry: ModelEntry | undefined, usage: LlmUsage): number | undefined {
    const pricing = entry?.pricing;
    if (!pricing || pricing.currency === 'CNY') return undefined;
    const inTok = usage.inputTokens ?? 0;
    const outTok = usage.outputTokens ?? 0;
    const cacheReadTok = usage.cacheReadTokens ?? 0;
    const cacheWriteTok = usage.cacheWriteTokens ?? 0;
    if (inTok + outTok + cacheReadTok + cacheWriteTok === 0) return undefined;
    let cost = 0;
    if (pricing.inputPerM) cost += (inTok / 1e6) * pricing.inputPerM;
    if (pricing.outputPerM) cost += (outTok / 1e6) * pricing.outputPerM;
    if (pricing.cacheReadPerM) cost += (cacheReadTok / 1e6) * pricing.cacheReadPerM;
    if (pricing.cacheWritePerM) cost += (cacheWriteTok / 1e6) * pricing.cacheWritePerM;
    return cost > 0 ? Math.round(cost * 1e4) / 1e4 : 0;
}
```

**Step 3: AgentExecution 类型 + store 累计方法**

`src/client/types/agent-types.ts` 的 AgentExecution 接口追加（contextUsage 字段旁）：

```ts
    /** 模型用量累计（v2 成本闭环；引擎报告原始 token 时累计，按次累加非覆盖） */
    tokenUsage?: {
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        /** 累计成本（USD，按模型定价估算；无定价时缺省） */
        costUsd?: number;
        updatedAt: string;
    };
```

`agent-execution-store.ts`（updateContextUsage 旁）：

```ts
    /** 累加 token 用量（每次模型响应的原始 token 拆分，累加而非覆盖；cost 由调用方计算传入） */
    async addTokenUsage(
        executionId: string,
        usage: {inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; costUsd?: number},
    ): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) return;
            const prev = execution.tokenUsage;
            const next = {
                inputTokens: (prev?.inputTokens ?? 0) + (usage.inputTokens ?? 0),
                outputTokens: (prev?.outputTokens ?? 0) + (usage.outputTokens ?? 0),
                cacheReadTokens: (prev?.cacheReadTokens ?? 0) + (usage.cacheReadTokens ?? 0),
                cacheWriteTokens: (prev?.cacheWriteTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
                ...(usage.costUsd !== undefined || prev?.costUsd !== undefined
                    ? {costUsd: Math.round(((prev?.costUsd ?? 0) + (usage.costUsd ?? 0)) * 1e4) / 1e4}
                    : {}),
                updatedAt: new Date().toISOString(),
            };
            execution.tokenUsage = next;
            await this.saveInternal(execution);
        });
    }
```

**Step 4: coordinator wiring（agent-coordinator.ts:398 的 usage 分支扩展）**

```ts
            if (meta.type === 'usage') {
                // 上下文用量（覆盖语义，原有逻辑不动）
                const usedTokens = Number(meta.usedTokens) || 0;
                const contextWindow = Number(meta.contextWindow) || 0;
                if (usedTokens > 0) {
                    this.store.updateContextUsage(executionId, usedTokens, contextWindow).catch(() => undefined);
                    // 广播（原有 agent-execution:usage 事件载荷追加 tokenUsage 字段）
                }
                // v2：原始 token 累计（累加语义）+ 成本估算
                const hasRawTokens = typeof meta.inputTokens === 'number' || typeof meta.outputTokens === 'number';
                if (hasRawTokens) {
                    const usage = {
                        inputTokens: Number(meta.inputTokens) || 0,
                        outputTokens: Number(meta.outputTokens) || 0,
                        cacheReadTokens: Number(meta.cacheReadTokens) || 0,
                        cacheWriteTokens: Number(meta.cacheWriteTokens) || 0,
                    };
                    const modelEntry = this.resolveModelEntryForExecution(executionId);
                    const costUsd = estimateCostUsd(modelEntry, usage);
                    this.store.addTokenUsage(executionId, {...usage, ...(costUsd !== undefined ? {costUsd} : {})}).catch(() => undefined);
                }
            }
```

`resolveModelEntryForExecution(executionId)`（coordinator 私有方法）：从执行记录的 engineId/model（若记录里没有当前模型名，从 `config.cliProvider.models` 读）→ `ModelProviderStore` 查该 provider 记录 → `models.find(m => m.id === modelId || m.id === tier.model)`。找不到返回 undefined（成本缺省，不报错）。

**Step 5: 广播事件载荷追加** `agent-execution:usage` 的 data 里带 `tokenUsage: {inputTokens, outputTokens, costUsd}`（前端 Task 13 消费）。

**Step 6: 验证 + Commit**

Run: `npx vitest run && npx tsc -p tsconfig.server.json --noEmit`

```bash
git add src/server/services/usage-cost.ts src/server/services/usage-cost.test.ts src/client/types/agent-types.ts src/server/services/agent-execution-store.ts src/server/services/agent-coordinator.ts src/server/routes/agent-execution.ts
git commit -m "feat(usage): accumulate token usage per execution with cost estimation"
```

---

### Task 12：codex / pi 引擎用量（尽力报告）

**Files:**
- Modify: `src/server/services/cli-providers/pi-provider.ts:825`（usage 事件补 token 字段——若 pi RPC 事件含 token 数据）
- Modify: `src/server/services/cli-providers/codex-provider.ts`（SDK 事件的 token_count 提取，尽力）

**Step 1: 探测 pi RPC 事件形状**

Run: `grep -n "usage\|token" src/server/services/cli-providers/pi-rpc-process.ts`（已确认为空）→ 需运行时确认：在 pi-provider 的 usage 发射点（825 行）打印一次 `JSON.stringify(meta)` 临时日志，跑一次真实 agent 执行，观察 pi RPC 是否带 token 明细。

- **若带**：映射到 `inputTokens/outputTokens`（字段名按实际调整），透传。
- **若不带**：保持现状（只报 usedTokens），在该行加注释 `// pi RPC 未暴露 token 明细，成本闭环对 pi 引擎暂缺（引擎升级后补`），**跳过 Step 2**。

**Step 2: codex-provider 事件探测（同法）**

@openai/codex-sdk 的事件流中 token 用量在 `token_count` 类事件（不同版本字段有差异）。实现：

```ts
// codex-provider 的 onEvent 处理内（按实际事件名调整）：
if (event.type === 'token_count' || event?.info?.token_count) {
    const tc = event.type === 'token_count' ? event : event.info.token_count;
    onOutput?.('', {
        type: 'usage',
        usedTokens: (tc.input_tokens ?? 0) + (tc.cached_input_tokens ?? 0),
        contextWindow: tc.context_window ?? 0,
        inputTokens: tc.input_tokens ?? 0,
        outputTokens: tc.output_tokens ?? 0,
        cacheReadTokens: tc.cached_input_tokens ?? 0,
    });
}
```

**Step 3: 验证 + Commit**

Run: `npx vitest run && npx tsc -p tsconfig.server.json --noEmit`

```bash
git commit -am "feat(usage): best-effort token reporting for codex/pi engines"
```

（**诚实预期**：本任务的结果可能是「确认引擎不暴露，注释留痕」——这也是合法产出，不要为了完成任务硬造字段。）

---

### Task 13：前端用量/成本展示

**Files:**
- Modify: `src/client/pages/AgentExecutionPage.tsx`（执行详情头部成本徽标）
- Modify: `src/client/types/agent-types.ts`（如 Task 11 已改则跳过）
- Modify: `src/client/locales/zh.json` / `en.json`

**Step 1: ContextIndicator 或执行头部加成本徽标**

在现有 contextUsage 指示器旁（`ContextIndicator.tsx` 或执行详情头部，选现有上下文用量展示的同一容器）：

```tsx
{execution.tokenUsage && (execution.tokenUsage.inputTokens > 0 || execution.tokenUsage.outputTokens > 0) && (
    <span
        className="inline-flex items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground"
        title={`${(execution.tokenUsage.inputTokens / 1000).toFixed(1)}k in · ${(execution.tokenUsage.outputTokens / 1000).toFixed(1)}k out`}
    >
        <Coins className="h-3 w-3"/>
        {execution.tokenUsage.costUsd !== undefined
            ? `$${execution.tokenUsage.costUsd.toFixed(4)}`
            : t('agentExecution.usageNoPricing')}
    </span>
)}
```

（lucide 的 `Coins` 图标；`usageNoPricing` = "无定价（供应商页可为模型配置单价）"。）

**Step 2: WS 实时更新**——`agent-execution:usage` 事件载荷已带 tokenUsage（Task 11），前端事件处理处把它合并进本地执行状态（找到现有 `agent-execution:usage` 的 store/页面 handler 追加合并逻辑）。

**Step 3: 验证 + Commit**

Run: `npx tsc -p tsconfig.client.json --noEmit && pnpm build:frontend`

```bash
git add src/client/pages/AgentExecutionPage.tsx src/client/locales/
git commit -m "feat(usage): token/cost badge on execution detail"
```

---

## 收尾：全量验证与文档

### Task 14：全量验证 + 文档更新

**Step 1: 全量验证**

```bash
pnpm lint           # ESLint 0 error（warn 基线不增即可）
pnpm test           # 35+ 文件 348+ 用例全过（新增约 25 个用例）
pnpm build          # 三端 tsc + vite build
```

**Step 2: 冒烟（手动）**

1. 用旧版 `models.json`（string[] models）启动应用 → 供应商页显示正常、模型名不丢
2. 保存任一记录 → 磁盘文件 `version: 2`、models 为对象数组、旧 key 解密正常
3. 从预设新建「DeepSeek」→ kind=pi、id=pi:deepseek、baseUrl 预填、测试连接走探测端点
4. 模型拉取 → deepseek-chat 带种子 contextWindow/pricing chip
5. ModelConfigModal 配置 light → 指向另一 Provider → 跑一次 Prompt 优化 → 日志确认走了 light Provider
6. 跑一次 agent 执行（claude 引擎）→ 执行详情出现 token 徽标；有定价模型显示 $ 金额

**Step 3: 文档**

- 根 `CLAUDE.md` 变更记录追加一行（操作=更新，概述 v2）
- `src/server/services/model-provider-types.ts` 头注释已随 Task 2 更新
- API 路由总览表补 `GET /api/model-providers/presets`

**Step 4: 最终 Commit**

```bash
git add CLAUDE.md
git commit -m "docs: model provider v2 changelog + API table"
```

---

## 附：任务依赖图

```
Task 1 (shared contract)
  ├─ Task 2+3 (types v2 + store migration)  ─ 合并 commit
  │    └─ Task 4 (presets)
  │         └─ Task 5+6 (routes + FE)       ─ 合并 commit
  ├─ Task 7+8 (routing: config + facade)    ─ 合并 commit
  │         └─ Task 9 (light wiring + UI)
  └─ Task 10 (usage types + claude pipeline)
       └─ Task 11 (accumulate + cost)
            ├─ Task 12 (codex/pi best-effort)
            └─ Task 13 (FE badge)
Task 14 (final verify + docs)
```

**风险提示（执行者注意）**：
1. Task 3 的「修既有测试断言」可能波及 pi-provider.test.ts / claude-provider.test.ts 中消费 `rec.models` 的 fake 数据（string → ModelEntry），按失败信息逐个改。
2. `normalizeRecordInput`（Task 5）中 body.protocol 校验失败返回 400 会破坏旧版前端提交（旧前端不传 protocol，走 kind 推断分支，不受影响）。
3. Task 8 的 `resolveProviderFor` 对 light Provider 的 dispose 是 fire-and-forget；routing 频繁切换时可能有短暂双实例并存，属预期（旧实例在下一轮 GC 前自然退出，无资源泄漏路径——dispose 最终都会被调用）。
4. pi RPC / codex SDK 的 usage 字段名需运行时确认（Task 12 已内置探测步骤），**不要凭文档猜字段名直接上**。
