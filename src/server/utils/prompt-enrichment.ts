/**
 * @module prompt-enrichment
 * @description Prompt 增强工具
 *
 * 将记忆系统的上下文信息注入到原始 prompt 中，
 * 使 AI 执行时能感知用户偏好和项目特征。
 * 注入的上下文限制在 1200 字符以内（含最多 5 条 Top-K 召回的记忆笔记），避免 token 浪费。
 */
import type {MemoryService} from '../services/memory/memory-service.js';

/** 上下文增强块的最大字符数（用户画像/项目特征 ~300 + 5 条记忆笔记 ~150/条） */
const MAX_ENRICHMENT_LENGTH = 1200;

/**
 * 增强 prompt：在原始 prompt 前注入记忆上下文
 *
 * @param originalPrompt - 原始 prompt 文本
 * @param memoryService - 记忆服务实例（可选，undefined 时直接返回原始 prompt）
 * @param workspacePath - 工作空间路径
 * @returns 增强后的 prompt，或原始 prompt（无可用记忆时）
 */
export function enrichPrompt(
    originalPrompt: string,
    memoryService: MemoryService | undefined,
    workspacePath: string,
): string {
    if (!memoryService) return originalPrompt;

    // 按当前任务相关度召回记忆笔记（queryPrompt = 原始 prompt，Top-K 评分）
    const enrichment = memoryService.buildContextEnrichment(workspacePath, originalPrompt);
    if (!enrichment) return originalPrompt;

    // 截断过长的增强内容
    const truncated = enrichment.length > MAX_ENRICHMENT_LENGTH
        ? enrichment.substring(0, MAX_ENRICHMENT_LENGTH) + '...'
        : enrichment;

    return `## Learned Context\n${truncated}\n\n## Task\n${originalPrompt}`;
}
