/**
 * @module model-provider-store
 * @description 自有模型供应商配置存储服务
 *
 * 本项目独立的模型供应商配置入口，统一读写 `~/.aico/models.json`。
 * 参考 pi 项目的 CredentialStore / ModelsStore 模式（JSON 文件后端 + 按 provider 键索引），
 * 但简化为单文件、单表结构，并额外负责：
 * - API Key 的 AES-256-GCM 加密落盘 / 解密读取
 * - 外部 CLI 配置的自动导入（增量叠加、高优先级覆盖低优先级）
 * - 对外输出的脱敏（listSafe/getSafe 不返回明文 API Key）
 */

import fs from 'fs';
import path from 'path';
import {APP_DATA_DIR} from '../utils/constants.js';
import {
    decryptSecret,
    encryptSecret,
    getOrCreateSecretKeyFromFile,
    isEncrypted,
} from '../utils/crypto-utils.js';
import {
    detectExternalSources,
    mergeExternalProviders,
    readExternalProviders,
} from './model-provider-import.js';
import type {
    ExternalSourceStatus,
    ImportSummary,
    ModelEntry,
    ModelPricing,
    ModelProviderInput,
    ModelProviderRecord,
    ModelProvidersFile,
    SafeModelProviderRecord,
} from './model-provider-types.js';
import {inferProtocol} from './model-provider-types.js';

/** 掩码显示：保留前 4 位与后 4 位，其余用 … 替代 */
function maskApiKey(key: string): string {
    if (key.length <= 8) return `${key.slice(0, 2)}…`;
    return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

// === v2 归一化（磁盘旧格式 → 内存 ModelEntry 结构） ===

/** 清洗单个定价对象：非数字字段丢弃 */
function normalizePricing(raw: unknown): ModelPricing | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const p = raw as Record<string, unknown>;
    const inputPerM = Number(p.inputPerM);
    const outputPerM = Number(p.outputPerM);
    if (!Number.isFinite(inputPerM) || !Number.isFinite(outputPerM)) return undefined;
    const pricing: ModelPricing = {inputPerM, outputPerM};
    const cacheRead = Number(p.cacheReadPerM);
    const cacheWrite = Number(p.cacheWritePerM);
    if (Number.isFinite(cacheRead)) pricing.cacheReadPerM = cacheRead;
    if (Number.isFinite(cacheWrite)) pricing.cacheWritePerM = cacheWrite;
    if (p.currency === 'USD' || p.currency === 'CNY') pricing.currency = p.currency;
    return pricing;
}

/**
 * 归一化单个模型条目：string → {id}；对象 → 清洗保留合法字段；非法 → null。
 * 导出供路由层在写入前复用同一套清洗规则。
 */
export function normalizeModelEntry(raw: unknown): ModelEntry | null {
    if (typeof raw === 'string') return raw.trim() ? {id: raw.trim()} : null;
    if (!raw || typeof raw !== 'object') return null;
    const m = raw as Record<string, unknown>;
    if (typeof m.id !== 'string' || !m.id.trim()) return null;
    const entry: ModelEntry = {id: m.id.trim()};
    if (typeof m.label === 'string' && m.label.trim()) entry.label = m.label.trim();
    const cw = Number(m.contextWindow);
    if (Number.isFinite(cw) && cw > 0) entry.contextWindow = Math.floor(cw);
    const mt = Number(m.maxTokens);
    if (Number.isFinite(mt) && mt > 0) entry.maxTokens = Math.floor(mt);
    const pricing = normalizePricing(m.pricing);
    if (pricing) entry.pricing = pricing;
    if (m.capabilities && typeof m.capabilities === 'object') {
        const c = m.capabilities as Record<string, unknown>;
        const caps: ModelEntry['capabilities'] = {};
        if (c.vision === true) caps.vision = true;
        if (c.tools === true) caps.tools = true;
        if (c.thinking === true) caps.thinking = true;
        if (Object.keys(caps).length > 0) entry.capabilities = caps;
    }
    return entry;
}

/** 归一化整条磁盘记录（v1 string[] models / 缺失 protocol → 按 kind 推断回填） */
function normalizeRecord(raw: Record<string, unknown>): ModelProviderRecord | null {
    if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
    const models = Array.isArray(raw.models)
        ? raw.models.map(normalizeModelEntry).filter((m): m is ModelEntry => m !== null)
        : [];
    const rec = {...raw} as unknown as ModelProviderRecord;
    rec.models = models;
    if (rec.protocol === undefined) {
        const inferred = inferProtocol(rec.kind);
        if (inferred) rec.protocol = inferred;
    }
    return rec;
}

/**
 * 模型供应商配置存储服务
 */
export class ModelProviderStore {
    /** 自有配置文件绝对路径 */
    private readonly file: string;
    /** 加密密钥文件绝对路径 */
    private readonly secretFile: string;

    /**
     * @param configDir - 可选，配置目录，默认为 ~/.aico
     */
    constructor(configDir?: string) {
        const dir = configDir ?? APP_DATA_DIR;
        this.file = path.join(dir, 'models.json');
        this.secretFile = path.join(dir, '.secret-key');
    }

    /** 配置文件路径 */
    getFile(): string {
        return this.file;
    }

    /** 确保目录存在 */
    private ensureDir(): void {
        const dir = path.dirname(this.file);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, {recursive: true});
    }

    /** 读取密钥（不存在则创建） */
    private getKey(): Buffer {
        return getOrCreateSecretKeyFromFile(this.secretFile);
    }

    /** 加载整份文件，容错返回空结构（磁盘 v1/v2 均归一化为 v2 内存结构） */
    private loadFile(): ModelProvidersFile {
        if (!fs.existsSync(this.file)) return {version: 2, providers: []};
        try {
            const parsed = JSON.parse(fs.readFileSync(this.file, 'utf-8')) as ModelProvidersFile;
            if (!parsed || !Array.isArray(parsed.providers)) return {version: 2, providers: []};
            const providers = parsed.providers
                .map((r) => normalizeRecord(r as unknown as Record<string, unknown>))
                .filter((r): r is ModelProviderRecord => r !== null);
            return {version: 2, providers};
        } catch {
            return {version: 2, providers: []};
        }
    }

    /** 保存整份文件（落盘即升级为 v2） */
    private saveFile(data: ModelProvidersFile): void {
        this.ensureDir();
        fs.writeFileSync(this.file, JSON.stringify({...data, version: 2}, null, 2), 'utf-8');
    }

    /** 将磁盘记录（apiKey 密文）解密为内存记录（apiKey 明文） */
    private decryptRecord(rec: ModelProviderRecord): ModelProviderRecord {
        if (rec.apiKey && isEncrypted(rec.apiKey)) {
            try {
                return {...rec, apiKey: decryptSecret(rec.apiKey, this.getKey())};
            } catch {
                // 密钥缺失/损坏时降级：apiKey 置空，避免运行时使用错误密钥
                return {...rec, apiKey: undefined};
            }
        }
        return rec;
    }

    /** 将内存记录（apiKey 明文）加密为磁盘记录（apiKey 密文） */
    private encryptRecord(rec: ModelProviderRecord): ModelProviderRecord {
        if (rec.apiKey && !isEncrypted(rec.apiKey)) {
            return {...rec, apiKey: encryptSecret(rec.apiKey, this.getKey())};
        }
        return rec;
    }

    /**
     * 列出所有供应商记录（apiKey 解密为明文）。
     * 仅用于内部逻辑，不要直接暴露给 API。
     *
     * **按 id 去重**：外部导入曾把同 id 的记录追加在手动记录之后，形成重复条目
     * （页面上出现两条同名供应商；取用时"后写入者胜"，会静默用回外部导入的旧 key）。
     * 去重优先级：manual / builtin（用户显式配置）> external（导入快照）。
     */
    list(): ModelProviderRecord[] {
        const providers = this.loadFile().providers.map((r) => this.decryptRecord(r));
        const byId = new Map<string, ModelProviderRecord>();
        for (const rec of providers) {
            const prev = byId.get(rec.id);
            if (!prev) {
                byId.set(rec.id, rec);
                continue;
            }
            // 已有记录：用户显式配置优先；同级时以文件中靠后者（较新）为准
            const prevIsUser = prev.source !== 'external';
            const recIsUser = rec.source !== 'external';
            if (recIsUser || !prevIsUser) byId.set(rec.id, rec);
        }
        return Array.from(byId.values());
    }

    /**
     * 清理文件中的重复 id 记录（自愈已存在的脏数据）。
     * @returns 被移除的记录 id 列表
     */
    pruneDuplicates(): string[] {
        const data = this.loadFile();
        const kept = new Map<string, ModelProviderRecord & {apiKey?: string}>();
        const removed: string[] = [];
        for (const raw of data.providers) {
            const prev = kept.get(raw.id);
            if (!prev) {
                kept.set(raw.id, raw);
                continue;
            }
            const prevIsUser = prev.source !== 'external';
            const rawIsUser = raw.source !== 'external';
            if (rawIsUser || !prevIsUser) {
                kept.set(raw.id, raw);
            }
            removed.push(raw.id);
        }
        if (removed.length > 0) {
            data.providers = Array.from(kept.values());
            this.saveFile(data);
        }
        return removed;
    }

    /** 列出脱敏后的安全视图（用于 API 响应） */
    listSafe(): SafeModelProviderRecord[] {
        return this.list().map(toSafeRecord);
    }

    /** 按 id 获取记录（apiKey 明文），不存在返回 undefined */
    get(id: string): ModelProviderRecord | undefined {
        const rec = this.loadFile().providers.find((r) => r.id === id);
        return rec ? this.decryptRecord(rec) : undefined;
    }

    /** 按 id 获取脱敏记录 */
    getSafe(id: string): SafeModelProviderRecord | undefined {
        const rec = this.get(id);
        return rec ? toSafeRecord(rec) : undefined;
    }

    /**
     * 创建或更新一条供应商记录。
     *
     * - 若新记录的 apiKey 为空且已存在旧记录，则保留旧记录的 apiKey（避免误删）
     * - models / env 缺省（undefined）时保留旧值，避免 API 部分更新误清空已有配置
     * - apiKey 会被加密后落盘
     * - 自动更新 updatedAt
     */
    upsert(input: ModelProviderInput): ModelProviderRecord {
        const data = this.loadFile();
        const idx = data.providers.findIndex((r) => r.id === input.id);

        let next: ModelProviderRecord;
        if (idx >= 0) {
            const prev = this.decryptRecord(data.providers[idx]);
            // apiKey 为空视为「不修改」，保留旧值
            const apiKey = input.apiKey !== undefined && input.apiKey !== ''
                ? input.apiKey
                : prev.apiKey;
            next = {
                ...prev,
                ...input,
                apiKey,
                // models/env 缺省（undefined）时保留旧值，避免 API 部分更新误清空已有配置；
                // models 元素允许 string | ModelEntry（写入前统一归一化）
                models: input.models !== undefined
                    ? input.models.map(normalizeModelEntry).filter((m): m is ModelEntry => m !== null)
                    : prev.models,
                env: input.env !== undefined ? input.env : prev.env,
                updatedAt: new Date().toISOString(),
            };
            data.providers[idx] = this.encryptRecord(next);
        } else {
            next = {
                ...input,
                models: input.models
                    ? input.models.map(normalizeModelEntry).filter((m): m is ModelEntry => m !== null)
                    : [],
                updatedAt: new Date().toISOString(),
            };
            data.providers.push(this.encryptRecord(next));
        }

        this.saveFile(data);
        return next;
    }

    /**
     * 删除指定 id 的记录
     * @returns 是否删除成功
     */
    delete(id: string): boolean {
        const data = this.loadFile();
        const idx = data.providers.findIndex((r) => r.id === id);
        if (idx < 0) return false;
        data.providers.splice(idx, 1);
        this.saveFile(data);
        return true;
    }

    /**
     * 检测外部 CLI 配置源（不落盘，仅检测）
     */
    detectExternal(): ExternalSourceStatus[] {
        return detectExternalSources();
    }

    /**
     * 自动导入外部 CLI 配置到自有配置文件。
     *
     * 融合策略：
     * - 只更新 source === 'external' 的记录（手动/内置记录不受影响）
     * - 增量叠加：不同供应商全部保留
     * - 高优先级覆盖低优先级同名配置项
     *
     * @returns 导入结果摘要
     */
    importExternal(): ImportSummary {
        const incoming = readExternalProviders();
        const data = this.loadFile();

        const externalExisting = data.providers.filter((r) => r.source === 'external');
        const others = data.providers.filter((r) => r.source !== 'external');

        const merged = mergeExternalProviders(
            externalExisting.map((r) => this.decryptRecord(r)),
            incoming,
        );

        // 防重复：外部导入不得追加与用户显式配置（manual/builtin）同 id 的记录
        // —— 曾因此出现两条同 id 记录，取用时后写入者胜，静默用回导入的旧 key。
        const takenIds = new Set(others.map((r) => r.id));
        const mergedDeduped = merged.filter((r) => !takenIds.has(r.id));

        // 加密落盘
        const nextFile: ModelProvidersFile = {
            version: 1,
            providers: [...others, ...mergedDeduped.map((r) => this.encryptRecord(r))],
        };
        this.saveFile(nextFile);

        const skipped = detectExternalSources()
            .filter((s) => !s.available)
            .map((s) => s.source);

        return {
            imported: mergedDeduped.filter((r) => r.source === 'external').map((r) => r.id),
            skipped,
            total: nextFile.providers.length,
        };
    }
}

/** 转为脱敏安全视图 */
function toSafeRecord(rec: ModelProviderRecord): SafeModelProviderRecord {
    return {
        id: rec.id,
        kind: rec.kind,
        protocol: rec.protocol,
        label: rec.label,
        enabled: rec.enabled,
        hasApiKey: !!rec.apiKey,
        apiKeyMasked: rec.apiKey ? maskApiKey(rec.apiKey) : undefined,
        baseUrl: rec.baseUrl,
        env: rec.env,
        models: rec.models,
        defaultModel: rec.defaultModel,
        source: rec.source,
        importedFrom: rec.importedFrom,
        importedAt: rec.importedAt,
        updatedAt: rec.updatedAt,
    };
}
