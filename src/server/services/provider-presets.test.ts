/**
 * @file provider-presets 单元测试
 * @description 校验预设表的三用数据源：表单预设 / 探测端点 / 模型元数据种子。
 */

import {describe, expect, it} from 'vitest';
import {
    MODEL_METADATA_SEEDS,
    PI_PROVIDER_ENV_KEYS,
    PROVIDER_PRESETS,
    findModelSeed,
    findPreset,
} from './provider-presets.js';

describe('PROVIDER_PRESETS', () => {
    it('覆盖 pi 探测端点表的全部供应商（id 一一对应，字段完整）', () => {
        for (const p of PROVIDER_PRESETS) {
            expect(p.id).toBeTruthy();
            expect(p.label).toBeTruthy();
            expect(p.baseUrl).toMatch(/^https?:\/\//);
            expect(['anthropic', 'openai-compat', 'pi-native']).toContain(p.protocol);
        }
        // PI_PROVIDER_ENDPOINTS 全部 17 家都有预设
        expect(PROVIDER_PRESETS.length).toBe(17);
    });

    it('deepseek 预设：openai-compat 协议 + 建议 pi kind + env 键存在', () => {
        const ds = findPreset('deepseek')!;
        expect(ds).toBeDefined();
        expect(ds.protocol).toBe('openai-compat');
        expect(ds.kind).toBe('pi');
        expect(ds.baseUrl).toBe('https://api.deepseek.com');
        expect(PI_PROVIDER_ENV_KEYS['deepseek']).toBe('DEEPSEEK_API_KEY');
    });

    it('anthropic 预设：anthropic 协议 + 建议 claude kind', () => {
        const a = findPreset('anthropic')!;
        expect(a).toBeDefined();
        expect(a.protocol).toBe('anthropic');
        expect(a.kind).toBe('claude');
    });

    it('findPreset 未知 id 返回 undefined', () => {
        expect(findPreset('no-such-provider')).toBeUndefined();
    });
});

describe('MODEL_METADATA_SEEDS', () => {
    it('每个条目都有正数 contextWindow，定价字段为有限数字', () => {
        for (const [id, meta] of Object.entries(MODEL_METADATA_SEEDS)) {
            expect(id).toBeTruthy();
            expect(Number.isFinite(meta.contextWindow)).toBe(true);
            expect(meta.contextWindow).toBeGreaterThan(0);
            if (meta.pricing) {
                expect(Number.isFinite(meta.pricing.inputPerM)).toBe(true);
                expect(Number.isFinite(meta.pricing.outputPerM)).toBe(true);
            }
        }
    });

    it('findModelSeed 精确命中与日期变体前缀命中', () => {
        expect(findModelSeed('deepseek-chat')).toBeDefined();
        // 供应商端点常返回带日期的变体名（如 claude-sonnet-4-5-20250929）
        expect(findModelSeed('claude-sonnet-4-5-20250929')?.contextWindow).toBe(200000);
        expect(findModelSeed('totally-unknown-model')).toBeUndefined();
    });
});

describe('PI_PROVIDER_ENV_KEYS（自 pi-provider 迁出共享）', () => {
    it('覆盖主要供应商且值为合法环境变量名', () => {
        expect(Object.keys(PI_PROVIDER_ENV_KEYS).length).toBeGreaterThanOrEqual(20);
        for (const envName of Object.values(PI_PROVIDER_ENV_KEYS)) {
            expect(envName).toMatch(/^[A-Z0-9_]+$/);
        }
    });
});
