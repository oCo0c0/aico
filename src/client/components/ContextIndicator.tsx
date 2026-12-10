/**
 * @file ContextIndicator.tsx
 * @description 上下文窗口使用量指示器（输入框上方）
 *
 * 显示格式对齐 Orca：「已用 234K / 1.0M · 23%」，即「最大 1M、现在用了多少 K」。
 *
 * 数据源优先级：
 * 1. `usage` 属性 —— 引擎报告的真实 usage（pi message.usage / Claude assistant.usage），
 *    服务端经 agent-execution:usage 事件下发并持久化到执行记录；与引擎自身压缩触发同口径，
 *    压缩后自动回落。这是**准确值**。
 * 2. 无 usage 时 —— 用会话日志字符数估算（粗略兜底），并在文案上标注「估算」。
 *
 * 颜色：<70% 绿（安全）、70-85% 黄（接近压缩线）、≥85% 红（即将压缩/溢出）。
 */

import {useMemo} from 'react';
import {AlertCircle, Activity, Coins} from 'lucide-react';
import {estimateTokens, calculateUsagePercentage, getUsageTheme, formatTokenCount} from '../lib/token-estimator';
import {cn} from '../lib/utils';

/** 引擎报告的上下文用量（与 app-store ContextUsage 同构） */
export interface ContextUsageLike {
    usedTokens: number;
    /** 模型窗口大小；0 = 引擎未报告 */
    contextWindow: number;
}

/** token 用量累计 + 估算成本（与服务端 AgentExecution.tokenUsage 同构；成本闭环 v2） */
export interface TokenUsageLike {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    /** 累计成本（USD）；模型未配置定价时缺省 */
    costUsd?: number;
}

interface ContextIndicatorProps {
    /** 会话日志内容（无 usage 时用于估算 token） */
    logs?: string[];
    /** 单个日志字符串（用于替代 logs） */
    logText?: string;
    /** 引擎报告的真实用量（优先于估算） */
    usage?: ContextUsageLike | null;
    /** token 用量累计与估算成本（可选；显示为成本徽标） */
    tokenUsage?: TokenUsageLike | null;
    /** 估算模式下的最大 token 容量（默认 1M，与主流模型对齐） */
    maxTokens?: number;
    /** 自定义类名 */
    className?: string;
    /** 新会话建议回调（超过 85% 时触发） */
    onSuggestNewSession?: () => void;
}

/** 估算模式下无数据时的窗口默认值 */
const DEFAULT_WINDOW = 1_000_000;

export default function ContextIndicator({
    logs,
    logText,
    usage,
    tokenUsage,
    maxTokens = DEFAULT_WINDOW,
    className = '',
    onSuggestNewSession,
}: ContextIndicatorProps) {
    const {usedTokens, window, percentage, theme, exact} = useMemo(() => {
        // 1) 引擎真实 usage（窗口未知时用默认窗口算百分比，但标记为非精确）
        if (usage && usage.usedTokens > 0) {
            const w = usage.contextWindow > 0 ? usage.contextWindow : maxTokens;
            const pct = calculateUsagePercentage(usage.usedTokens, w);
            return {usedTokens: usage.usedTokens, window: w, percentage: pct, theme: getUsageTheme(pct), exact: usage.contextWindow > 0};
        }
        // 2) 字符估算兜底
        const content = logText || (logs ? logs.join('\n') : '');
        const used = estimateTokens(content);
        const pct = calculateUsagePercentage(used, maxTokens);
        return {usedTokens: used, window: maxTokens, percentage: pct, theme: getUsageTheme(pct), exact: false};
    }, [usage, logs, logText, maxTokens]);

    // 圆环进度条
    const circumference = 2 * Math.PI * 18; // r=18
    const strokeDashoffset = circumference - (percentage / 100) * circumference;

    const showWarning = percentage >= 85;
    const isEmpty = usedTokens <= 0;

    return (
        <div className={cn('flex items-center gap-2', className)} title={
            exact
                ? '模型返回的真实上下文用量（与引擎自动压缩同口径）'
                : '引擎尚未报告用量，按日志字符数估算'
        }>
            {/* 圆环进度条 */}
            <div className="relative w-10 h-10">
                <svg className="transform -rotate-90 w-10 h-10">
                    <circle cx="20" cy="20" r="18" fill="none" className="stroke-muted/30" strokeWidth="3"/>
                    <circle
                        cx="20"
                        cy="20"
                        r="18"
                        fill="none"
                        className={cn('transition-all duration-500', theme.color.replace('text-', 'stroke-'))}
                        strokeWidth="3"
                        strokeDasharray={circumference}
                        strokeDashoffset={strokeDashoffset}
                        strokeLinecap="round"
                    />
                </svg>
                <div className="absolute inset-0 flex items-center justify-center">
                    {showWarning
                        ? <AlertCircle className={cn('h-4 w-4 animate-pulse', theme.color)}/>
                        : <Activity className={cn('h-4 w-4', theme.color)}/>}
                </div>
            </div>

            {/* 文本：已用 234K / 1.0M · 23%（下方可选成本徽标） */}
            <div className="flex flex-col">
                {tokenUsage && (tokenUsage.inputTokens > 0 || tokenUsage.outputTokens > 0) && (
                    <span
                        className="mb-0.5 inline-flex items-center gap-1 self-start rounded-full border border-border/60 bg-muted/30 px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground"
                        title={`${formatTokenCount(tokenUsage.inputTokens)} in · ${formatTokenCount(tokenUsage.outputTokens)} out${
                            (tokenUsage.cacheReadTokens ?? 0) + (tokenUsage.cacheWriteTokens ?? 0) > 0
                                ? ` · ${formatTokenCount((tokenUsage.cacheReadTokens ?? 0) + (tokenUsage.cacheWriteTokens ?? 0))} cache`
                                : ''
                        }`}
                    >
                        <Coins className="h-3 w-3"/>
                        {tokenUsage.costUsd !== undefined
                            ? `$${tokenUsage.costUsd.toFixed(4)}`
                            : '成本未配置'}
                    </span>
                )}
                <div className="flex items-center gap-2">
                    {isEmpty ? (
                        <span className="text-xs text-muted-foreground">暂无对话</span>
                    ) : (
                        <>
                            <span className="text-xs text-muted-foreground">上下文</span>
                            <span className={cn('text-xs font-medium tabular-nums', theme.color)}>
                                {formatTokenCount(usedTokens)}
                            </span>
                            <span className="text-xs text-muted-foreground tabular-nums">
                                / {formatTokenCount(window)}
                            </span>
                            <span className={cn('text-xs tabular-nums', theme.color)}>
                                · {percentage.toFixed(0)}%
                            </span>
                            {!exact && (
                                <span className="text-[10px] text-muted-foreground/70">估算</span>
                            )}
                            {showWarning && onSuggestNewSession && (
                                <button
                                    onClick={onSuggestNewSession}
                                    className={cn(
                                        'text-xs px-2 py-0.5 rounded border transition-colors',
                                        theme.color, theme.bg, theme.border, 'hover:opacity-80'
                                    )}
                                >
                                    开始新会话
                                </button>
                            )}
                        </>
                    )}
                </div>
                {showWarning && !onSuggestNewSession && (
                    <span className="text-xs text-muted-foreground">建议开始新会话</span>
                )}
            </div>
        </div>
    );
}
