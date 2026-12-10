import {describe, expect, it} from 'vitest';
import {aggregateCostByProvider, type CostAggregationInput} from './cost-analytics.js';

function mkExec(overrides: Partial<CostAggregationInput['executions'][number]>): CostAggregationInput['executions'][number] {
    return {
        id: 'exec-1',
        providerId: 'claude',
        sessionEngine: 'claude',
        model: 'claude-sonnet-4-5',
        status: 'completed',
        updatedAt: '2026-12-10T10:00:00Z',
        tokenUsage: {inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0},
        ...overrides,
    };
}

describe('aggregateCostByProvider', () => {
    const modelIndex = new Map([
        ['claude-sonnet-4-5', {id: 'claude-sonnet-4-5', pricing: {inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3}}],
        ['deepseek-chat', {id: 'deepseek-chat', pricing: {inputPerM: 0.27, outputPerM: 1.1}}],
    ]);

    it('按供应商聚合 token 与成本', () => {
        const result = aggregateCostByProvider({
            executions: [
                mkExec({
                    id: 'a', providerId: 'claude', model: 'claude-sonnet-4-5',
                    tokenUsage: {inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 500_000, cacheWriteTokens: 0},
                }),
                mkExec({
                    id: 'b', providerId: 'pi:deepseek', sessionEngine: 'pi', model: 'deepseek-chat',
                    tokenUsage: {inputTokens: 2_000_000, outputTokens: 200_000, cacheReadTokens: 0, cacheWriteTokens: 0},
                }),
                mkExec({
                    id: 'c', providerId: 'claude', model: 'claude-sonnet-4-5',
                    tokenUsage: {inputTokens: 500_000, outputTokens: 50_000, cacheReadTokens: 0, cacheWriteTokens: 0},
                }),
            ],
            modelIndex,
        });

        expect(result.byProvider).toHaveLength(2);
        const claude = result.byProvider.find((p) => p.providerId === 'claude')!;
        expect(claude.executions).toBe(2);
        expect(claude.inputTokens).toBe(1_500_000);
        expect(claude.costUsd).toBeCloseTo(6.9, 2); // a: 3+1.5+0.15 = 4.65; c: 1.5+0.75 = 2.25
        const ds = result.byProvider.find((p) => p.providerId === 'pi:deepseek')!;
        expect(ds.executions).toBe(1);
        expect(ds.costUsd).toBeCloseTo(2 * 0.27 + 0.2 * 1.1, 4);
        expect(result.totals.executions).toBe(3);
        expect(result.totals.costUsd).toBeCloseTo(claude.costUsd! + ds.costUsd!, 2);
    });

    it('providerId 缺省回落 sessionEngine（旧记录）', () => {
        const result = aggregateCostByProvider({
            executions: [
                mkExec({providerId: undefined, sessionEngine: 'pi', model: undefined}),
            ],
            modelIndex,
        });
        expect(result.byProvider[0].providerId).toBe('pi');
    });

    it('无定价模型：token 照聚、costUsd 缺省并计入 noPricing 计数', () => {
        const result = aggregateCostByProvider({
            executions: [
                mkExec({model: 'unknown-model', tokenUsage: {inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0}}),
            ],
            modelIndex,
        });
        expect(result.byProvider[0].inputTokens).toBe(100);
        expect(result.byProvider[0].costUsd).toBeUndefined();
        expect(result.byProvider[0].hasPricing).toBe(false);
        expect(result.totals.noPricingExecutions).toBe(1);
    });

    it('无 tokenUsage 的执行不计入', () => {
        const result = aggregateCostByProvider({
            executions: [mkExec({tokenUsage: undefined})],
            modelIndex,
        });
        expect(result.byProvider).toHaveLength(0);
        expect(result.totals.executions).toBe(0);
    });

    it('按供应商降序排列（成本优先，无成本按 token）', () => {
        const result = aggregateCostByProvider({
            executions: [
                mkExec({id: 'cheap', providerId: 'pi:deepseek', sessionEngine: 'pi', model: 'deepseek-chat',
                    tokenUsage: {inputTokens: 100_000, outputTokens: 10_000, cacheReadTokens: 0, cacheWriteTokens: 0}}),
                mkExec({id: 'expensive', providerId: 'claude', model: 'claude-sonnet-4-5',
                    tokenUsage: {inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0}}),
            ],
            modelIndex,
        });
        expect(result.byProvider[0].providerId).toBe('claude');
    });
});
