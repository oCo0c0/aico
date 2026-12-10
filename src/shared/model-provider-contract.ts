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
