/**
 * @module memory-notes-store
 * @description 用户手动记忆笔记存储
 *
 * 与自动收集的「项目事实 / 用户画像 / 反馈日志」并列的第四类记忆：
 * 用户通过 `/memory add <内容>` 显式写入的长期记忆（约定、偏好、注意事项等），
 * 存放于 `~/.aico/memory/notes.json`，可按工作区归属与关键词检索。
 */
import path from 'path';
import {randomUUID} from 'crypto';
import {MEMORY_DIR} from '../../utils/constants.js';
import {JsonStore} from '../json-store.js';

/**
 * 查询分词：英文按词（≥2 字符）、中文按字符 bigram（中文无空格，整句不切分会永远 0 命中）
 */
function tokenizeQuery(query: string): string[] {
    const out = new Set<string>();
    for (const tok of query.toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5_-]+/)) {
        if (!tok) continue;
        if (/[\u4e00-\u9fa5]/.test(tok[0])) {
            // 中文片段：bigram（长度 1 的单字也保留）
            const chars = Array.from(tok);
            if (chars.length === 1) out.add(chars[0]);
            for (let i = 1; i < chars.length; i++) out.add(`${chars[i - 1]}${chars[i]}`);
        } else if (tok.length >= 2) {
            out.add(tok);
        }
    }
    return Array.from(out);
}

/** 记忆笔记条目 */
export interface MemoryNote {
    id: string;
    /** 笔记正文 */
    content: string;
    /** 归属工作区（空串表示全局） */
    workspacePath: string;
    /** 关键词标签 */
    tags: string[];
    /** 来源：manual = 用户手写；compact = 上下文压缩摘要；auto = 执行后提炼 */
    source: 'manual' | 'compact' | 'auto';
    /** 语义指纹（auto 记忆去重用；旧记录缺省） */
    fingerprint?: string;
    /** 置信度 0~1（仅 auto 来源） */
    confidence?: number;
    /** 过期时间 ISO（仅 auto 来源；到期后不再参与召回） */
    expiresAt?: string;
    createdAt: string;
    updatedAt: string;
}

const STORE_FILE = path.join(MEMORY_DIR, 'notes.json');

/**
 * 记忆笔记存储
 */
export class MemoryNotesStore extends JsonStore<MemoryNote> {
    constructor(storeFile?: string) {
        super({defaultPath: STORE_FILE, maxRecords: 500, sortField: 'createdAt'}, storeFile);
    }

    /**
     * 新增笔记
     * @param content - 笔记正文
     * @param workspacePath - 归属工作区（可选）
     * @param source - 来源（默认 manual）
     * @param tags - 标签（可选）
     * @param extra - auto 记忆的元数据（指纹/置信度/过期时间）
     */
    add(
        content: string,
        workspacePath = '',
        source: MemoryNote['source'] = 'manual',
        tags: string[] = [],
        extra: Pick<MemoryNote, 'fingerprint' | 'confidence' | 'expiresAt'> = {},
    ): MemoryNote {
        const now = new Date().toISOString();
        const note: MemoryNote = {
            id: randomUUID(),
            content: content.trim(),
            workspacePath,
            tags,
            source,
            ...extra,
            createdAt: now,
            updatedAt: now,
        };
        this.upsert(note);
        return note;
    }

    /** 按工作区过滤（含全局笔记） */
    listFor(workspacePath?: string): MemoryNote[] {
        const all = this.list();
        if (!workspacePath) return all;
        return all.filter(n => !n.workspacePath || n.workspacePath === workspacePath);
    }

    /** 关键词检索（正文 / 标签，大小写不敏感） */
    search(keyword: string, workspacePath?: string): MemoryNote[] {
        const kw = keyword.trim().toLowerCase();
        if (!kw) return [];
        return this.listFor(workspacePath).filter(n =>
            n.content.toLowerCase().includes(kw)
            || n.tags.some(t => t.toLowerCase().includes(kw)));
    }

    /** 判定笔记是否已过期（无 expiresAt 视为永不过期） */
    isExpired(note: MemoryNote, now = Date.now()): boolean {
        if (!note.expiresAt) return false;
        const t = Date.parse(note.expiresAt);
        return Number.isFinite(t) && t <= now;
    }

    /**
     * 按任务相关度召回 Top-K 记忆笔记（轻量分词 + 标签加权 + 工作区亲和 + 置信度/时效）。
     * 过期笔记不参与召回；manual 来源始终优先于 auto（用户显式写的比模型推断的可靠）。
     * 无关键词命中时兜底返回最新 2 条 manual 笔记（auto 笔记无命中不注入，避免噪音）。
     */
    retrieveRelevant(query: string, workspacePath?: string, topK = 5): MemoryNote[] {
        const candidates = this.listFor(workspacePath).filter((n) => !this.isExpired(n));
        if (candidates.length === 0 || topK <= 0) return [];

        const tokens = tokenizeQuery(query);

        if (tokens.length === 0) {
            return candidates.filter((n) => n.source === 'manual').slice(0, Math.min(2, topK));
        }

        const scored = candidates.map((note, idx) => {
            const text = note.content.toLowerCase();
            const tags = note.tags.map((t) => t.toLowerCase());
            let score = 0;
            for (const tok of tokens) {
                if (tags.some((t) => t.includes(tok))) score += 3;
                if (text.includes(tok)) score += 1;
            }
            if (workspacePath && note.workspacePath === workspacePath) {
                score += 0.5;
            }
            // manual 来源加权：用户显式记忆比模型推断的可靠
            if (note.source === 'manual') score += 1;
            // auto 来源按置信度打折
            if (note.source === 'auto') score *= 0.5 + 0.5 * (note.confidence ?? 0.5);
            // 轻微时效偏置（listFor 已按 createdAt 倒序）
            score += Math.max(0, 0.2 - idx * 0.002);
            return {note, score};
        });

        return scored
            .filter((s) => s.score >= 1)
            .sort((a, b) => b.score - a.score)
            .slice(0, topK)
            .map((s) => s.note);
    }

    /** 同工作区（含全局）指定来源的指纹集合（去重闸门用） */
    fingerprintsFor(workspacePath?: string, source?: MemoryNote['source']): Set<string> {
        const set = new Set<string>();
        for (const n of this.listFor(workspacePath)) {
            if (source && n.source !== source) continue;
            if (n.fingerprint) set.add(n.fingerprint);
        }
        return set;
    }

    /** 同工作区（含全局）指定来源的最近一条创建时间（冷却期判定用） */
    latestCreatedAt(workspacePath?: string, source?: MemoryNote['source']): string | undefined {
        const list = this.listFor(workspacePath).filter((n) => !source || n.source === source);
        return list.length > 0 ? list[0].createdAt : undefined;
    }

    /** 同工作区（含全局）指定来源的条数 */
    countFor(workspacePath?: string, source?: MemoryNote['source']): number {
        return this.listFor(workspacePath).filter((n) => !source || n.source === source).length;
    }
}
