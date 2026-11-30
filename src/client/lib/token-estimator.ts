/**
 * @file token-estimator.ts
 * @description Token 使用量估算与格式化工具
 *
 * 上下文指示器的数据源优先级（对齐 Orca：引擎报告的真实 usage > 字符估算）：
 * 1. 引擎真实 usage —— pi 的 message.usage / Claude 的 assistant.usage，经服务端
 *    agent-execution:usage 事件下发，与引擎自身压缩触发同口径；
 * 2. 字符估算 —— 仅在引擎未报告（如 codex、或会话刚开始还没有模型响应）时兜底。
 */

/**
 * 估算文本的 token 数量（兜底用；真实 usage 见 ContextIndicator 的 usage 属性）
 *
 * 规则（基于 Claude tokenizer 特性）：
 * - 中文字符：约 1.5 tokens/字符
 * - 英文单词：约 0.25 tokens/单词（约 4 chars/token）
 * - 代码 token：约 0.3 tokens/token
 * - 标点/符号：约 0.5 tokens/个
 *
 * @param text - 要估算的文本
 * @returns 估算的 token 数
 */
export function estimateTokens(text: string): number {
    if (!text) return 0;

    let tokens = 0;

    // 检测中文字符
    const chineseChars = text.match(/[一-龥]/g);
    const chineseCount = chineseChars?.length || 0;

    // 检测英文单词
    const englishWords = text.match(/[a-zA-Z]+/g);
    const englishCount = englishWords?.length || 0;

    // 检测代码关键字（简化）
    const codeKeywords = text.match(/\b(function|const|let|var|if|else|return|import|export|class|interface|type|async|await)\b/g);
    const codeCount = codeKeywords?.length || 0;

    // 计算
    tokens += chineseCount * 1.5;           // 中文
    tokens += englishCount * 0.25;         // 英文
    tokens += codeCount * 0.3;             // 代码
    tokens += (text.length - chineseCount - (englishCount * 5)) * 0.1; // 其他字符（平均）

    return Math.ceil(tokens);
}

/**
 * 计算上下文使用百分比
 *
 * @param usedTokens - 已使用的 token 数量
 * @param maxTokens - 最大 token 容量
 * @returns 使用百分比（0-100，保留 1 位小数）
 */
export function calculateUsagePercentage(usedTokens: number, maxTokens: number): number {
    if (maxTokens <= 0) return 0;
    const pct = (usedTokens / maxTokens) * 100;
    return Math.min(100, Math.max(0, pct));
}

/**
 * 获取使用状态对应的颜色主题（与 pi 压缩阈值同节奏：接近上限才报警）
 *
 * @param percentage - 使用百分比
 * @returns 颜色主题对象
 */
export function getUsageTheme(percentage: number) {
    if (percentage < 70) {
        return {
            color: 'text-emerald-500',
            bg: 'bg-emerald-500/10',
            border: 'border-emerald-500/20',
            status: 'safe'
        };
    } else if (percentage < 85) {
        return {
            color: 'text-yellow-500',
            bg: 'bg-yellow-500/10',
            border: 'border-yellow-500/20',
            status: 'warning'
        };
    } else {
        return {
            color: 'text-red-500',
            bg: 'bg-red-500/10',
            border: 'border-red-500/20',
            status: 'critical'
        };
    }
}

/**
 * 格式化 token 数量显示（标准 K/M 表示：<1000 原样，<1M 取整 K，≥1M 一位小数 M）
 *
 * 例：512 → "512"，234567 → "235K"，1000000 → "1.0M"
 *
 * @param tokens - token 数量
 * @returns 格式化字符串
 */
export function formatTokenCount(tokens: number): string {
    if (!Number.isFinite(tokens) || tokens <= 0) return '0';
    if (tokens >= 1_000_000) {
        return `${(tokens / 1_000_000).toFixed(1)}M`;
    }
    if (tokens >= 1000) {
        return `${Math.round(tokens / 1000)}K`;
    }
    return String(Math.round(tokens));
}
