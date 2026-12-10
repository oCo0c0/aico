/**
 * @file cost-analytics.ts
 * @description 成本聚合的前端类型镜像（与服务端 services/cost-analytics.ts 对齐）。
 * 聚合行/汇总结构的单一事实来源在服务端；此处只做接口响应的类型声明。
 */

/** 单供应商聚合行 */
export interface ProviderCostRow {
    providerId: string;
    label: string;
    executions: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    /** 累计成本（USD；全部执行均无定价时缺省） */
    costUsd?: number;
    /** 是否所有执行都有定价（false = 提示补定价） */
    hasPricing: boolean;
}

/** GET /api/analytics/cost 响应 */
export interface CostAggregation {
    byProvider: ProviderCostRow[];
    totals: {
        executions: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        costUsd?: number;
        noPricingExecutions: number;
    };
    window: {
        considered: number;
        aggregated: number;
        limit: number;
    };
}
