/**
 * @module cost-analytics
 * @description 模型成本按供应商聚合（纯函数，无副作用）。
 *
 * 数据源：agent-executions/*.json 的 tokenUsage 累计 + providerId/model 归属字段；
 * 定价：ModelProviderStore 各记录的 models[].pricing（找不到模型或无定价时成本缺省，
 * token 照常聚合并在 noPricingExecutions 计数——提示用户去供应商页补定价）。
 */

import {estimateCostUsd} from './usage-cost.js';
import type {LlmUsage, ModelEntry} from '../../shared/model-provider-contract.js';

/** 聚合输入的执行记录子集（与 types/agent-execution.ts 对齐的松投影） */
export interface CostAggregationInput {
    executions: Array<{
        id: string;
        providerId?: string;
        sessionEngine?: string;
        model?: string;
        status?: string;
        updatedAt?: string;
        tokenUsage?: LlmUsage & {costUsd?: number};
    }>;
    /** 模型 id → 元数据（含定价）；来自 ModelProviderStore 全部启用记录 */
    modelIndex: Map<string, ModelEntry>;
}

/** 单供应商聚合行 */
export interface ProviderCostRow {
    /** 供应商归属：内置引擎 id 或 custom 记录 id（旧记录回落 sessionEngine） */
    providerId: string;
    /** 供应商显示名（模型供应商页记录 label 或引擎 id 原样） */
    label: string;
    executions: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    /** 累计成本（USD；全部执行均无定价时缺省） */
    costUsd?: number;
    /** 是否所有执行都有定价（false = 有执行缺定价，提示补齐） */
    hasPricing: boolean;
}

/** 聚合结果 */
export interface CostAggregation {
    byProvider: ProviderCostRow[];
    totals: {
        executions: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        costUsd?: number;
        /** 缺定价的执行数（去供应商页配置模型定价后可估算） */
        noPricingExecutions: number;
    };
}

/**
 * 聚合成本按供应商。
 * - 归属：exec.providerId ?? exec.sessionEngine（v2 前的历史记录回落引擎 id）
 * - 成本：优先用执行记录已存的 tokenUsage.costUsd（执行时估算快照）；
 *   缺省时按当前 modelIndex 定价补算（定价可能已补，历史快照更准）
 * - 排序：有成本按成本降序，无成本按 output token 降序
 */
export function aggregateCostByProvider(input: CostAggregationInput): CostAggregation {
    const rows = new Map<string, ProviderCostRow>();
    const totals = {
        executions: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        noPricingExecutions: 0,
    };
    let totalCost = 0;
    let hasAnyCost = false;

    for (const exec of input.executions) {
        const tu = exec.tokenUsage;
        if (!tu) continue; // 无用量数据不计数

        const providerId = exec.providerId || exec.sessionEngine || 'unknown';
        let row = rows.get(providerId);
        if (!row) {
            row = {
                providerId,
                label: providerId,
                executions: 0,
                inputTokens: 0,
                outputTokens: 0,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                hasPricing: true,
            };
            rows.set(providerId, row);
        }

        row.executions += 1;
        row.inputTokens += tu.inputTokens ?? 0;
        row.outputTokens += tu.outputTokens ?? 0;
        row.cacheReadTokens += tu.cacheReadTokens ?? 0;
        row.cacheWriteTokens += tu.cacheWriteTokens ?? 0;
        totals.executions += 1;
        totals.inputTokens += tu.inputTokens ?? 0;
        totals.outputTokens += tu.outputTokens ?? 0;
        totals.cacheReadTokens += tu.cacheReadTokens ?? 0;
        totals.cacheWriteTokens += tu.cacheWriteTokens ?? 0;

        // 成本：已存快照优先，缺省按当前定价补算
        let cost = tu.costUsd;
        if (cost === undefined && exec.model) {
            const entry = input.modelIndex.get(exec.model);
            cost = estimateCostUsd(entry, tu);
        }
        if (cost !== undefined) {
            row.costUsd = Math.round(((row.costUsd ?? 0) + cost) * 1e4) / 1e4;
            totalCost += cost;
            hasAnyCost = true;
        } else {
            row.hasPricing = false;
            totals.noPricingExecutions += 1;
        }
    }

    const byProvider = Array.from(rows.values()).sort((a, b) => {
        if (a.costUsd !== undefined && b.costUsd !== undefined) return b.costUsd - a.costUsd;
        if (a.costUsd !== undefined) return -1;
        if (b.costUsd !== undefined) return 1;
        return b.outputTokens - a.outputTokens;
    });

    return {
        byProvider,
        totals: {
            ...totals,
            ...(hasAnyCost ? {costUsd: Math.round(totalCost * 1e4) / 1e4} : {}),
        },
    };
}
