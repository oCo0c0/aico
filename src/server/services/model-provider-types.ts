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
    /** API Key（磁盘密文，内存明文） */
    apiKey?: string;
    /** API Base URL */
    baseUrl?: string;
    /** 额外环境变量（如中转代理、组织 ID 等） */
    env?: Record<string, string>;
    /** 模型列表（v2 元数据；旧文件 string[] 由 store 归一化） */
    models: ModelEntry[];
    /** 默认模型 */
    defaultModel?: string;
    /** 记录来源 */
    source: ModelProviderSource;
    /** 外部导入来源描述（如 ~/.claude/settings.json） */
    importedFrom?: string;
    /** 导入时间（ISO 8601） */
    importedAt?: string;
    /** 最后更新时间（ISO 8601） */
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

/**
 * 外部数据源检测结果
 */
export interface ExternalSourceStatus {
    /** 数据源标识 */
    source: ExternalSourceId;
    /** 显示名称 */
    label: string;
    /** 是否可用（目录/文件存在且内容合法） */
    available: boolean;
    /** 检测到的配置文件路径 */
    paths: string[];
    /** 解析出的供应商数量 */
    providerCount?: number;
    /** 不可用时的原因 */
    error?: string;
}

/**
 * 导入结果摘要
 */
export interface ImportSummary {
    /** 成功导入/更新的记录 ID */
    imported: string[];
    /** 跳过的数据源（不存在或不合法） */
    skipped: ExternalSourceId[];
    /** 导入后自有配置文件中的供应商总数 */
    total: number;
}

/**
 * 外部数据源导入优先级（高 → 低）
 * 高优先级覆盖低优先级的同名配置项。
 */
export const IMPORT_PRIORITY: readonly ExternalSourceId[] = ['claude', 'codex', 'pi'];
