/**
 * @module usage-cost
 * @description 用量成本估算（纯函数，无副作用）。
 *
 * 只处理 USD 定价；CNY 计价记录不参与估算（返回 undefined），避免汇率换算引入误差。
 * 定价来源：models.json v2 的 ModelEntry.pricing（供应商页可编辑，元数据种子提供参考值）。
 */

import type {LlmUsage, ModelEntry} from '../../shared/model-provider-contract.js';

/**
 * 估算单次用量成本（USD）。
 * 无定价 / CNY 计价 / 无 token 数据 → undefined；合法但零成本（单价为 0）→ 0。
 * 结果保留 4 位小数，避免浮点噪声进累计视图。
 */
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
