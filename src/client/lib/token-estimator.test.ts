/**
 * @module token-estimator.test
 * @description 上下文用量格式化回归（标准 K/M 表示：「最大 1M、现在用了多少 K」）
 */
import {describe, it, expect} from 'vitest';
import {calculateUsagePercentage, formatTokenCount} from './token-estimator';

describe('formatTokenCount · 标准 K/M 表示', () => {
    it('<1000 原样；<1M 取整 K；≥1M 一位小数 M', () => {
        expect(formatTokenCount(0)).toBe('0');
        expect(formatTokenCount(512)).toBe('512');
        expect(formatTokenCount(999)).toBe('999');
        expect(formatTokenCount(1000)).toBe('1K');
        expect(formatTokenCount(234_567)).toBe('235K');
        expect(formatTokenCount(999_999)).toBe('1000K');
        expect(formatTokenCount(1_000_000)).toBe('1.0M');
        expect(formatTokenCount(1_230_000)).toBe('1.2M');
    });

    it('非法输入回落 0', () => {
        expect(formatTokenCount(-5)).toBe('0');
        expect(formatTokenCount(Number.NaN)).toBe('0');
    });
});

describe('calculateUsagePercentage', () => {
    it('窗口为 0 / 负数时返回 0（引擎未报告窗口不产生 NaN）', () => {
        expect(calculateUsagePercentage(1000, 0)).toBe(0);
        expect(calculateUsagePercentage(1000, -1)).toBe(0);
    });

    it('超窗夹取 100；正常按比例', () => {
        expect(calculateUsagePercentage(2_000_000, 1_000_000)).toBe(100);
        expect(calculateUsagePercentage(250_000, 1_000_000)).toBe(25);
    });
});
