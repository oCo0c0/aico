/**
 * @file model-provider-types.ts
 * @description 模型供应商前端类型 —— 单源自共享契约。
 *
 * 契约类型（SafeModelProviderRecord / ModelEntry / ProviderPreset / LlmUsage 等）
 * 统一来自 `src/shared/model-provider-contract.ts`（前后端单源，不再手写第二份）；
 * 本文件只补充接口响应结构。
 */

export * from '../../shared/model-provider-contract';
import type {ModelEntry, ProviderPreset, SafeModelProviderRecord} from '../../shared/model-provider-contract';

/** GET /model-providers 响应 */
export interface ModelProvidersListResponse {
    providers: SafeModelProviderRecord[];
    file: string;
}

/** GET /model-providers/presets 响应（预设表 + 模型元数据种子，无任何密钥） */
export interface PresetsListResponse {
    presets: ProviderPreset[];
    modelSeeds: Record<string, Omit<ModelEntry, 'id'>>;
}

/** POST /model-providers/models/fetch 响应（v2：models 已合并元数据种子） */
export interface ModelsFetchResponse {
    models: ModelEntry[];
    endpoint: string;
}

/** POST /model-providers 响应 */
export interface UpsertResponse {
    success: boolean;
    provider: SafeModelProviderRecord;
}
