/**
 * @module provider-presets
 * @description 供应商预设表 —— 三用共享数据源：
 * 1. 表单预设：前端「从预设新建」下拉（GET /api/model-providers/presets）
 * 2. 探测端点：连通性测试 / 模型拉取的 baseUrl+modelsPath+auth（与 PI_PROVIDER_ENDPOINTS 同源）
 * 3. 模型元数据种子：拉取模型清单后按 id 合并 contextWindow/pricing（参考值，可编辑）
 *
 * 预设条目由 PI_PROVIDER_ENDPOINTS 推导（两表永不分叉），扩展了协议与展示元数据。
 */

import {PI_PROVIDER_ENDPOINTS} from './cli-providers/pi-provider-endpoints.js';
import type {ModelEntry, ProviderPreset} from '../../shared/model-provider-contract.js';

/**
 * 「模型供应商页」provider id → pi 认可的 API key 环境变量名。
 * （自 pi-provider.ts 迁出共享：presets 判断该供应商是否可经 pi 引擎执行；pi-provider 回 import。）
 * 仅映射帮助文档明示的变量；未列出的提供商走 pi 自身的 ~/.pi/agent/auth.json / OAuth。
 */
export const PI_PROVIDER_ENV_KEYS: Record<string, string> = {
    anthropic: 'ANTHROPIC_API_KEY',
    openai: 'OPENAI_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
    google: 'GEMINI_API_KEY',
    groq: 'GROQ_API_KEY',
    openrouter: 'OPENROUTER_API_KEY',
    xai: 'XAI_API_KEY',
    mistral: 'MISTRAL_API_KEY',
    fireworks: 'FIREWORKS_API_KEY',
    together: 'TOGETHER_API_KEY',
    cerebras: 'CEREBRAS_API_KEY',
    nvidia: 'NVIDIA_API_KEY',
    baseten: 'BASETEN_API_KEY',
    zai: 'ZAI_API_KEY',
    'zai-cn': 'ZAI_CODING_CN_API_KEY',
    minimax: 'MINIMAX_API_KEY',
    moonshot: 'MOONSHOT_API_KEY',
    kimi: 'KIMI_API_KEY',
    qwen: 'QWEN_TOKEN_PLAN_API_KEY',
    'qwen-cn': 'QWEN_TOKEN_PLAN_CN_API_KEY',
    xiaomi: 'XIAOMI_API_KEY',
    azure: 'AZURE_OPENAI_API_KEY',
    opencode: 'OPENCODE_API_KEY',
    cloudflare: 'CLOUDFLARE_API_KEY',
};

/** 预设展示元数据（id 与 PI_PROVIDER_ENDPOINTS 键对齐；未列出的端点表条目用默认推导） */
const PRESET_META: Record<string, Omit<ProviderPreset, 'id' | 'baseUrl'>> = {
    anthropic: {label: 'Anthropic Claude', protocol: 'anthropic', kind: 'claude', website: 'https://console.anthropic.com', note: '官方 API，原生 Anthropic 协议'},
    deepseek: {label: 'DeepSeek', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.deepseek.com', note: 'OpenAI 兼容端点，经 pi 引擎执行'},
    'zai-coding-cn': {label: '智谱 GLM（Coding 套餐）', protocol: 'openai-compat', kind: 'pi', website: 'https://bigmodel.cn', note: '智谱编程套餐端点'},
    zai: {label: '智谱 GLM（国际）', protocol: 'openai-compat', kind: 'pi', website: 'https://z.ai', note: 'Z.AI 国际端点'},
    openai: {label: 'OpenAI', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.openai.com', note: '官方 API'},
    moonshot: {label: 'Moonshot 月之暗面', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.moonshot.cn'},
    kimi: {label: 'Kimi', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.moonshot.cn', note: 'Moonshot 旗下 Kimi'},
    qwen: {label: '通义千问（百炼）', protocol: 'openai-compat', kind: 'pi', website: 'https://bailian.aliyun.com'},
    'qwen-cn': {label: '通义千问（百炼 CN）', protocol: 'openai-compat', kind: 'pi', website: 'https://bailian.aliyun.com'},
    minimax: {label: 'MiniMax', protocol: 'openai-compat', kind: 'pi', website: 'https://platform.minimaxi.com'},
    xai: {label: 'xAI Grok', protocol: 'openai-compat', kind: 'pi', website: 'https://console.x.ai'},
    groq: {label: 'Groq', protocol: 'openai-compat', kind: 'pi', website: 'https://console.groq.com'},
    openrouter: {label: 'OpenRouter（聚合）', protocol: 'openai-compat', kind: 'pi', website: 'https://openrouter.ai', note: '聚合多家供应商的中转'},
    mistral: {label: 'Mistral', protocol: 'openai-compat', kind: 'pi', website: 'https://console.mistral.ai'},
    together: {label: 'Together AI', protocol: 'openai-compat', kind: 'pi', website: 'https://api.together.xyz'},
    fireworks: {label: 'Fireworks AI', protocol: 'openai-compat', kind: 'pi', website: 'https://fireworks.ai'},
    nvidia: {label: 'NVIDIA NIM', protocol: 'openai-compat', kind: 'pi', website: 'https://build.nvidia.com'},
};

/** 全量预设（由端点表推导，保证两表永不分叉） */
export const PROVIDER_PRESETS: ProviderPreset[] = Object.entries(PI_PROVIDER_ENDPOINTS).map(([id, ep]) => {
    const meta = PRESET_META[id];
    return {
        id,
        label: meta?.label ?? id,
        protocol: meta?.protocol ?? 'openai-compat',
        kind: meta?.kind ?? 'pi',
        baseUrl: ep.baseUrl,
        ...(meta?.website ? {website: meta.website} : {}),
        ...(meta?.note ? {note: meta.note} : {}),
    };
});

/** 按 id 查预设 */
export function findPreset(id: string): ProviderPreset | undefined {
    return PROVIDER_PRESETS.find((p) => p.id === id);
}

/**
 * 常用模型元数据种子（**参考值**，以各官网定价页为准；用户可在供应商页编辑覆盖）。
 * 用途：拉取模型清单后按 id 合并，让 contextWindow 指示与成本估算开箱可用。
 */
export const MODEL_METADATA_SEEDS: Record<string, Omit<ModelEntry, 'id'>> = {
    'claude-sonnet-4-5': {label: 'Claude Sonnet 4.5', contextWindow: 200000, maxTokens: 64000, capabilities: {vision: true, tools: true, thinking: true}, pricing: {inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75, currency: 'USD'}},
    'claude-opus-4-1': {label: 'Claude Opus 4.1', contextWindow: 200000, maxTokens: 32000, capabilities: {vision: true, tools: true, thinking: true}, pricing: {inputPerM: 15, outputPerM: 75, cacheReadPerM: 1.5, cacheWritePerM: 18.75, currency: 'USD'}},
    'claude-haiku-4-5': {label: 'Claude Haiku 4.5', contextWindow: 200000, maxTokens: 64000, capabilities: {vision: true, tools: true, thinking: true}, pricing: {inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25, currency: 'USD'}},
    'deepseek-chat': {label: 'DeepSeek Chat (V3)', contextWindow: 128000, maxTokens: 8192, capabilities: {tools: true}, pricing: {inputPerM: 0.27, outputPerM: 1.1, currency: 'USD'}},
    'deepseek-reasoner': {label: 'DeepSeek Reasoner (R1)', contextWindow: 128000, maxTokens: 65536, capabilities: {tools: true, thinking: true}, pricing: {inputPerM: 0.55, outputPerM: 2.19, currency: 'USD'}},
    'glm-4.6': {label: 'GLM-4.6', contextWindow: 200000, capabilities: {tools: true, thinking: true}, pricing: {inputPerM: 0.6, outputPerM: 2.2, currency: 'USD'}},
    'kimi-k2': {label: 'Kimi K2', contextWindow: 256000, capabilities: {tools: true}, pricing: {inputPerM: 0.6, outputPerM: 2.5, currency: 'USD'}},
    'qwen-max': {label: 'Qwen Max', contextWindow: 32768, capabilities: {tools: true}, pricing: {inputPerM: 1.2, outputPerM: 6, currency: 'USD'}},
    'qwen-plus': {label: 'Qwen Plus', contextWindow: 131072, capabilities: {tools: true}, pricing: {inputPerM: 0.4, outputPerM: 1.2, currency: 'CNY'}},
};

/** 按模型 id 查元数据种子（前缀匹配兜底：供应商端点可能返回 claude-sonnet-4-5-20250929 这类带日期变体） */
export function findModelSeed(modelId: string): Omit<ModelEntry, 'id'> | undefined {
    if (MODEL_METADATA_SEEDS[modelId]) return MODEL_METADATA_SEEDS[modelId];
    const hit = Object.keys(MODEL_METADATA_SEEDS).find((seedId) => modelId.startsWith(seedId));
    return hit ? MODEL_METADATA_SEEDS[hit] : undefined;
}
