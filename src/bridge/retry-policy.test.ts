/**
 * @module retry-policy.test
 * @description Claude bridge 错误分类与重试判定回归
 *
 * 覆盖：
 * - 限流（429/529）→ 可重试
 * - 瞬时网络错误（连接掀断/超时/流中途结束）→ 可重试（此前只重试限流，网络抖动直接失败）
 * - 上下文过长 / 鉴权 / 预算 → **不**重试（重试无意义，必须用户动作）
 * - SDK result 分类：max_turns / prompt_too_long / budget / other
 */
import {describe, it, expect} from 'vitest';
import {classifyResultError, isOverloaded, isRetryableError, isTransientNetworkError} from './retry-policy.mjs';

describe('retry-policy · 限流', () => {
    it('429/529/overloaded 判定为限流且可重试', () => {
        for (const m of ['HTTP 429 too many requests', '529 overloaded_error', 'Overloaded', 'rate limit exceeded']) {
            expect(isOverloaded(m)).toBe(true);
            expect(isRetryableError(m)).toBe(true);
        }
    });
});

describe('retry-policy · 瞬时网络错误（与 pi 侧 RETRYABLE_PROVIDER_ERROR_PATTERN 对齐）', () => {
    it('连接掀断 / 超时 / 流中途结束 → 可重试', () => {
        const cases = [
            'fetch failed: read ECONNRESET',
            'TypeError: fetch failed',
            'socket hang up',
            'Request timed out',
            'upstream connect error or disconnect/reset before headers',
            'terminated',
            'other side closed',
            'Stream ended without finish_reason',
            'Connection error: ETIMEDOUT',
        ];
        for (const m of cases) {
            expect(isTransientNetworkError(m), m).toBe(true);
            expect(isRetryableError(m), m).toBe(true);
        }
    });

    it('上下文过长 / 鉴权 / 预算 / 步数上限 → 不重试', () => {
        const cases = [
            'prompt is too long: 250000 tokens > 200000 maximum',
            'invalid x-api-key',
            'credit balance is too low',
            '已达单轮步数上限（50 轮）',
        ];
        for (const m of cases) {
            expect(isRetryableError(m), m).toBe(false);
        }
    });
});

describe('retry-policy · classifyResultError（SDK result 分类）', () => {
    it('error_max_turns → max_turns（不是失败）', () => {
        const r = classifyResultError({is_error: true, subtype: 'error_max_turns', num_turns: 50});
        expect(r.kind).toBe('max_turns');
        expect(r.message).toContain('50');
    });

    it('terminal_reason=prompt_too_long → 提示压缩或新建会话', () => {
        const r = classifyResultError({is_error: true, subtype: 'error_during_execution', terminal_reason: 'prompt_too_long'});
        expect(r.kind).toBe('prompt_too_long');
        expect(r.message).toContain('/compact');
        // 上下文过长不在重试范围
        expect(isRetryableError(r.message)).toBe(false);
    });

    it('budget → 预算上限', () => {
        expect(classifyResultError({is_error: true, subtype: 'error_max_budget_usd'}).kind).toBe('budget');
    });

    it('其余错误保留 result 文本；无文本时拼 subtype + terminal_reason', () => {
        expect(classifyResultError({is_error: true, result: 'boom'}).message).toBe('boom');
        expect(classifyResultError({is_error: true, subtype: 'error_during_execution', terminal_reason: 'x'}).message)
            .toBe('SDK error: error_during_execution（x） | no detail');
    });
});
