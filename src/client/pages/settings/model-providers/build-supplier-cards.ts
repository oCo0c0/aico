/**
 * @description 统一供应商卡数据组装（仿 Orca「供应商 → 账户」概念模型）。
 *
 * 把分散的三类实体组装成用户视角的「供应商」卡列表：
 * - 内置引擎（claude / codex）：SDK 直连的引擎级供应商
 * - pi 供应商（pi: 记录 + pi 原生检测的凭据供应商）：经 pi 引擎执行
 * - 自定义端点（kind=custom 记录）：经 openai-compat / claude 引擎执行
 *
 * 设计要点：
 * - kind/protocol/engine 等内部概念不出现在卡面——只在 badge 里以「经 Pi」等
 *   用户可理解的方式呈现接入链路
 * - 凭据来源透明化：应用配置 / pi CLI 同步（此前 Gemini 踩坑的盲区）
 * - 「使用中」与「一键切换」：active 判定按引擎归属，切换目标随卡片携带
 */

import type {SafeModelProviderRecord} from '../../../types/model-provider-types';

/** 卡片接入引擎（用户可读徽标） */
export type SupplierEngine = 'pi' | 'claude' | 'codex' | 'openai-compat';

/** 凭据来源（卡面透明化展示） */
export type CredentialSource = 'app' | 'pi-cli' | 'engine';

/** 卡片类别（决定可执行的操作集） */
export type SupplierCategory = 'builtin-engine' | 'pi-provider' | 'custom-endpoint';

/** 统一供应商卡（纯展示模型，组装自 providers + piMeta + active 状态） */
export interface SupplierCard {
    /** 卡片唯一键（列表渲染 key） */
    key: string;
    /** 供应商显示名 */
    label: string;
    /** 供应商 id（pi provider id / 内置引擎 id / custom 记录 id） */
    supplierId: string;
    category: SupplierCategory;
    engine: SupplierEngine;
    /** 引擎徽标文案（如 '经 Pi'） */
    engineBadge: string;
    /** 是否已连接（凭据/可用性齐备） */
    connected: boolean;
    /** 凭据来源（未配置时 undefined） */
    credentialSource?: CredentialSource;
    /** key 掩码（应用配置时显示） */
    keyMasked?: string;
    /** 自定义端点的 baseUrl */
    baseUrl?: string;
    /** 模型 id 列表（内置引擎卡为空——档位模型在选择器里） */
    models: string[];
    /** 默认模型（星标语义） */
    defaultModel?: string;
    /** pi CLI 检测到但应用未建记录（合成卡：无记录可编辑） */
    fromPiCliOnly: boolean;
    /** 对应的应用记录 id（可编辑/可删除；合成卡无） */
    recordId?: string;
    /** 当前使用中 */
    active: boolean;
}

/** 组装输入（页面侧从 store/API 收集） */
export interface SupplierCardInputs {
    /** models.json 供应商记录（脱敏视图） */
    providers: SafeModelProviderRecord[];
    /** pi 引擎原生检测出的「有凭据」provider id 集合（应用记录 + CLI 同步合并结果） */
    piProviders: string[];
    /** pi 引擎可用模型（provider 维度，用于补充卡面模型列表） */
    piModels: Array<{provider: string; id: string; name?: string}>;
    /** 当前激活的引擎/记录 id（config.cliProvider.active） */
    activeProvider: string;
    /** pi 引擎当前选定的底层 provider（config.cliProvider.models.pi.modelProvider） */
    piModelProvider?: string;
    /** 内置引擎可用性（providerCatalog：id → available） */
    engineAvailability?: Record<string, boolean>;
}

/** 供应商显示名映射（pi provider id / 内置引擎 → 用户可读名） */
const SUPPLIER_LABELS: Record<string, string> = {
    anthropic: 'Anthropic Claude',
    openai: 'OpenAI',
    google: 'Google Gemini',
    deepseek: 'DeepSeek',
    groq: 'Groq',
    xai: 'xAI Grok',
    openrouter: 'OpenRouter',
    ollama: 'Ollama',
    moonshot: 'Moonshot 月之暗面',
    kimi: 'Kimi',
    qwen: '通义千问',
    'qwen-cn': '通义千问（CN）',
    'zai-coding-cn': '智谱 GLM（Coding）',
    zai: '智谱 GLM',
    minimax: 'MiniMax',
    mistral: 'Mistral',
    together: 'Together AI',
    fireworks: 'Fireworks AI',
    nvidia: 'NVIDIA NIM',
    cerebras: 'Cerebras',
    claude: 'Anthropic Claude',
    codex: 'OpenAI Codex',
};

/** 供应商名解析（映射表 → 原样 id） */
export function supplierLabelOf(supplierId: string, fallback?: string): string {
    return SUPPLIER_LABELS[supplierId] ?? fallback ?? supplierId;
}

/** 内置引擎徽标 */
const ENGINE_BADGES: Record<SupplierEngine, string> = {
    pi: '经 Pi',
    claude: 'Claude 引擎',
    codex: 'Codex 引擎',
    'openai-compat': '兼容引擎',
};

/**
 * 组装统一供应商卡列表。
 *
 * 规则：
 * 1. 内置引擎卡：claude / codex（pi 引擎本身不出卡——它通过 pi 供应商卡体现）
 * 2. pi 供应商卡：应用 pi: 记录 ∪ pi 原生检测；凭据来源 app（有 key）> pi-cli（检测到）
 * 3. 自定义端点卡：kind=custom 记录
 * 4. active 判定：内置/记录按 activeProvider；pi 供应商按 piModelProvider
 * 5. 排序：使用中 → 已连接 → 未配置；同级按名称
 */
export function buildSupplierCards(inputs: SupplierCardInputs): SupplierCard[] {
    const cards: SupplierCard[] = [];
    const {providers, piProviders, piModels, activeProvider, piModelProvider, engineAvailability} = inputs;

    // === 1. 内置引擎卡（claude / codex） ===
    // models.json 的 kind=claude/codex 记录是引擎的 env 兜底凭据（ANTHROPIC_API_KEY
    // 等注入，见 loadOwnClaudeEnv）：有记录且填 key → 凭据来源「应用配置」并显示掩码；
    // 否则引擎自身凭据（CLI 安装/订阅登录）
    for (const engineId of ['claude', 'codex'] as const) {
        const engineRec = providers.find((r) => r.id === engineId && r.kind === engineId && r.enabled !== false);
        const hasAppKey = !!engineRec?.hasApiKey;
        cards.push({
            key: `engine:${engineId}`,
            label: supplierLabelOf(engineId, engineRec?.label),
            supplierId: engineId,
            category: 'builtin-engine',
            engine: engineId,
            engineBadge: ENGINE_BADGES[engineId],
            connected: hasAppKey || (engineAvailability?.[engineId] ?? true),
            credentialSource: hasAppKey ? 'app' : 'engine',
            keyMasked: hasAppKey ? engineRec?.apiKeyMasked : undefined,
            models: (engineRec?.models ?? []).map((m) => m.id),
            defaultModel: engineRec?.defaultModel,
            fromPiCliOnly: false,
            recordId: engineRec?.id,
            active: activeProvider === engineId,
        });
    }

    // === 2. pi 供应商卡（应用记录 ∪ pi 原生检测） ===
    // pi 原生检测集合（piProviders）里的 anthropic/openai 也出卡（与内置引擎卡并存，
    // 卡面「经 Pi」徽标区分接入链路——同一供应商两种接入是真实差异，不去重）
    const piRecords = providers.filter((r) => r.kind === 'pi');
    const seenPi = new Set<string>();
    for (const rec of piRecords) {
        const supplierId = rec.id.startsWith('pi:') ? rec.id.slice(3) : rec.id;
        seenPi.add(supplierId);
        const detected = piProviders.includes(supplierId);
        const hasAppKey = rec.hasApiKey;
        // 应用记录无 key 但 pi 检测到 → CLI 凭据生效（合并语义，见 syncIsolatedPiAuth）
        const credentialSource: CredentialSource | undefined = hasAppKey
            ? 'app'
            : detected ? 'pi-cli' : undefined;
        // 模型并集：记录模型优先，pi 检测的补充（去重保序）
        const recModelIds = (rec.models ?? []).map((m) => m.id);
        const detectedIds = piModels.filter((m) => m.provider === supplierId).map((m) => m.id);
        const modelSet = new Set(recModelIds);
        const models = [...recModelIds, ...detectedIds.filter((id) => !modelSet.has(id))];
        cards.push({
            key: `pi:${supplierId}`,
            label: supplierLabelOf(supplierId, rec.label),
            supplierId,
            category: 'pi-provider',
            engine: 'pi',
            engineBadge: ENGINE_BADGES.pi,
            connected: credentialSource !== undefined,
            credentialSource,
            keyMasked: hasAppKey ? rec.apiKeyMasked : undefined,
            models,
            defaultModel: rec.defaultModel,
            fromPiCliOnly: false,
            recordId: rec.id,
            active: activeProvider === 'pi' && piModelProvider === supplierId,
        });
    }
    // pi 原生检测、应用无记录 → 合成卡（如 CLI /login 配置的 google）
    for (const supplierId of piProviders) {
        if (seenPi.has(supplierId)) continue;
        const models = piModels.filter((m) => m.provider === supplierId).map((m) => m.id);
        cards.push({
            key: `pi:${supplierId}`,
            label: supplierLabelOf(supplierId),
            supplierId,
            category: 'pi-provider',
            engine: 'pi',
            engineBadge: ENGINE_BADGES.pi,
            connected: true,
            credentialSource: 'pi-cli',
            models,
            fromPiCliOnly: true,
            active: activeProvider === 'pi' && piModelProvider === supplierId,
        });
    }

    // === 3. 自定义端点卡（kind=custom） ===
    for (const rec of providers.filter((r) => r.kind === 'custom')) {
        const engine: SupplierEngine = rec.protocol === 'openai-compat' ? 'openai-compat' : 'claude';
        const models = (rec.models ?? []).map((m) => m.id);
        cards.push({
            key: `custom:${rec.id}`,
            label: rec.label || rec.id,
            supplierId: rec.id,
            category: 'custom-endpoint',
            engine,
            engineBadge: ENGINE_BADGES[engine],
            connected: rec.hasApiKey && !!rec.baseUrl && models.length > 0,
            credentialSource: rec.hasApiKey ? 'app' : undefined,
            keyMasked: rec.apiKeyMasked,
            baseUrl: rec.baseUrl,
            models,
            defaultModel: rec.defaultModel,
            fromPiCliOnly: false,
            recordId: rec.id,
            active: activeProvider === rec.id,
        });
    }

    // === 4. 排序：使用中 → 已连接 → 未配置；同级按名称 ===
    const rank = (c: SupplierCard) => (c.active ? 0 : c.connected ? 1 : 2);
    return cards.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}
