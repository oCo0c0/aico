/**
 * @file usage-cost 单元测试
 * @description 成本估算纯函数：定价计算、缓存计费、货币过滤、零值边界。
 */

import {describe, expect, it} from 'vitest';
import {estimateCostUsd} from './usage-cost.js';
import type {ModelEntry} from '../shared/model-provider-contract.js';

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
            {id: 'm', pricing: {inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75}},
            {inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000},
        );
        expect(cost).toBeCloseTo(4.05, 4); // 0.3 + 3.75
    });

    it('无定价返回 undefined', () => {
        expect(estimateCostUsd({id: 'm'}, {inputTokens: 100})).toBeUndefined();
        expect(estimateCostUsd(undefined, {inputTokens: 100})).toBeUndefined();
    });

    it('CNY 货币忽略（仅 USD 计，避免汇率换算误差）', () => {
        expect(
            estimateCostUsd({id: 'm', pricing: {inputPerM: 1, outputPerM: 1, currency: 'CNY'}}, {inputTokens: 1}),
        ).toBeUndefined();
    });

    it('零 token 返回 undefined；全零成本返回 0', () => {
        expect(estimateCostUsd({id: 'm', pricing: {inputPerM: 3, outputPerM: 15}}, {})).toBeUndefined();
        expect(estimateCostUsd({id: 'm', pricing: {inputPerM: 0, outputPerM: 0}}, {inputTokens: 100})).toBe(0);
    });

    it('结果保留 4 位小数（避免浮点噪声）', () => {
        const cost = estimateCostUsd(
            {id: 'm', pricing: {inputPerM: 0.27, outputPerM: 1.1}},
            {inputTokens: 1234, outputTokens: 567},
        );
        // 1234/1e6*0.27 + 567/1e6*1.1 = 0.00095688 → round4 = 0.001
        expect(cost).toBe(0.001);
    });
});
