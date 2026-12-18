/**
 * @module build-supplier-cards.test
 * @description 统一供应商卡组装逻辑回归测试（v3 Orca 式重构）。
 *
 * 覆盖（每条对应一个组装规则）：
 * - 三类实体出卡：内置引擎 / pi 供应商（记录 ∪ 检测）/ 自定义端点
 * - 凭据来源判定：app（有 key）> pi-cli（检测到）> 未配置
 * - pi CLI 合成卡（应用无记录、检测到凭据 → fromPiCliOnly，无 recordId）
 * - kind=claude/codex 记录合并进内置引擎卡（env 兜底凭据语义）
 * - active 判定：pi 供应商按 piModelProvider，其余按 activeProvider
 * - 排序：使用中 → 已连接 → 未配置
 */

import {describe, it, expect} from 'vitest';
import {buildSupplierCards, supplierLabelOf} from './build-supplier-cards';
import type {SafeModelProviderRecord} from '../../../types/model-provider-types';

/** 构造脱敏记录（测试最小字段） */
function rec(over: Partial<SafeModelProviderRecord> & Pick<SafeModelProviderRecord, 'id' | 'kind'>): SafeModelProviderRecord {
    return {
        label: over.id,
        enabled: true,
        hasApiKey: false,
        models: [],
        source: 'manual',
        updatedAt: '2026-12-18T00:00:00.000Z',
        ...over,
    } as SafeModelProviderRecord;
}

describe('buildSupplierCards（统一供应商卡组装）', () => {
    it('三类实体出卡：内置引擎 + pi 供应商 + 自定义端点', () => {
        const cards = buildSupplierCards({
            providers: [
                rec({id: 'pi:deepseek', kind: 'pi', hasApiKey: true, apiKeyMasked: 'sk-68b…', models: [{id: 'deepseek-chat'}], defaultModel: 'deepseek-chat'}),
                rec({id: 'my-relay', kind: 'custom', protocol: 'openai-compat', hasApiKey: true, baseUrl: 'https://relay.example.com', models: [{id: 'gpt-x'}]}),
            ],
            piProviders: ['deepseek'],
            piModels: [{provider: 'deepseek', id: 'deepseek-chat'}],
            activeProvider: 'claude',
            engineAvailability: {claude: true, codex: false},
        });

        const keys = cards.map((c) => c.key);
        expect(keys).toContain('engine:claude');
        expect(keys).toContain('engine:codex');
        expect(keys).toContain('pi:deepseek');
        expect(keys).toContain('custom:my-relay');
        // pi 引擎本身不出卡（经 pi 供应商卡体现）
        expect(keys).not.toContain('engine:pi');
    });

    it('pi 卡凭据来源：应用记录有 key → app；无 key 但检测到 → pi-cli', () => {
        const cards = buildSupplierCards({
            providers: [
                rec({id: 'pi:deepseek', kind: 'pi', hasApiKey: true}),
                rec({id: 'pi:google', kind: 'pi', hasApiKey: false}), // 记录存在没填 key，CLI 凭据生效
            ],
            piProviders: ['deepseek', 'google'],
            piModels: [],
            activeProvider: 'pi',
        });
        const deepseek = cards.find((c) => c.key === 'pi:deepseek')!;
        const google = cards.find((c) => c.key === 'pi:google')!;
        expect(deepseek.credentialSource).toBe('app');
        expect(google.credentialSource).toBe('pi-cli');
    });

    it('pi CLI 合成卡：检测到但应用无记录 → fromPiCliOnly，无 recordId 可编辑但有「配置」入口', () => {
        const cards = buildSupplierCards({
            providers: [],
            piProviders: ['google'],
            piModels: [{provider: 'google', id: 'gemini-2.5-pro'}, {provider: 'google', id: 'gemini-2.5-flash'}],
            activeProvider: 'pi',
            piModelProvider: 'google',
        });
        const google = cards.find((c) => c.key === 'pi:google')!;
        expect(google.fromPiCliOnly).toBe(true);
        expect(google.recordId).toBeUndefined();
        expect(google.credentialSource).toBe('pi-cli');
        expect(google.models).toEqual(['gemini-2.5-pro', 'gemini-2.5-flash']);
        expect(google.active).toBe(true);
    });

    it('kind=claude/codex 记录合并进内置引擎卡（env 兜底凭据 → credentialSource=app + 掩码）', () => {
        const cards = buildSupplierCards({
            providers: [rec({id: 'claude', kind: 'claude', hasApiKey: true, apiKeyMasked: 'sk-an…'})],
            piProviders: [],
            piModels: [],
            activeProvider: 'claude',
        });
        const engine = cards.find((c) => c.key === 'engine:claude')!;
        expect(engine.credentialSource).toBe('app');
        expect(engine.keyMasked).toBe('sk-an…');
        expect(engine.recordId).toBe('claude');
        // 无记录的 codex 引擎 → 引擎自身凭据
        const codex = cards.find((c) => c.key === 'engine:codex')!;
        expect(codex.credentialSource).toBe('engine');
    });

    it('模型并集：记录模型优先，pi 检测的补充（去重保序）', () => {
        const cards = buildSupplierCards({
            providers: [rec({id: 'pi:deepseek', kind: 'pi', hasApiKey: true, models: [{id: 'deepseek-chat'}, {id: 'deepseek-reasoner'}]})],
            piProviders: ['deepseek'],
            piModels: [
                {provider: 'deepseek', id: 'deepseek-chat'},     // 与记录重复
                {provider: 'deepseek', id: 'deepseek-v3-new'},   // 检测独有
            ],
            activeProvider: 'pi',
            piModelProvider: 'deepseek',
        });
        const deepseek = cards.find((c) => c.key === 'pi:deepseek')!;
        expect(deepseek.models).toEqual(['deepseek-chat', 'deepseek-reasoner', 'deepseek-v3-new']);
    });

    it('active 判定：pi 供应商按 piModelProvider；custom 记录按 activeProvider', () => {
        const cards = buildSupplierCards({
            providers: [rec({id: 'my-relay', kind: 'custom', protocol: 'openai-compat', hasApiKey: true, baseUrl: 'u', models: [{id: 'm'}]})],
            piProviders: ['google'],
            piModels: [],
            activeProvider: 'my-relay', // 激活的是 custom 记录
        });
        const relay = cards.find((c) => c.key === 'custom:my-relay')!;
        const google = cards.find((c) => c.key === 'pi:google')!;
        expect(relay.active).toBe(true);
        expect(google.active).toBe(false);
    });

    it('排序：使用中 → 已连接 → 未配置（同级按名称）', () => {
        const cards = buildSupplierCards({
            providers: [
                rec({id: 'pi:zai', kind: 'pi', hasApiKey: true}),                       // 已连接
                rec({id: 'pi:deepseek', kind: 'pi'}),                                    // 未配置（无 key 无检测）
            ],
            piProviders: ['google'],                                                     // 已连接（CLI 同步）
            piModels: [],
            activeProvider: 'pi',
            piModelProvider: 'zai',                                                      // zai 使用中
            engineAvailability: {claude: true, codex: true},
        });
        const ranks = cards.map((c) => c.active ? 'A' : c.connected ? 'B' : 'C');
        // 使用中的在最前，未配置的在最后（排序稳定性：同级按 label）
        expect(ranks[0]).toBe('A');
        expect(ranks[ranks.length - 1]).toBe('C');
        const sorted = [...ranks].sort();
        expect(ranks).toEqual(sorted);
    });

    it('供应商名映射与兜底', () => {
        expect(supplierLabelOf('google')).toBe('Google Gemini');
        expect(supplierLabelOf('zai-coding-cn')).toContain('智谱');
        expect(supplierLabelOf('unknown-provider')).toBe('unknown-provider');
        expect(supplierLabelOf('unknown-provider', 'Fallback')).toBe('Fallback');
    });
});
