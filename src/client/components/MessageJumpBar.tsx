/**
 * @file MessageJumpBar.tsx
 * @description 消息快速跳转栏 —— LogViewer 底部的横向刻度条（scrubber）。
 *
 *   形态：作为日志面板的固定底栏渲染（工具栏 / 滚动区 / 本条 三段布局），
 *   每条用户消息一个刻度 —— 点击定位、滚动联动高亮、悬停预览。
 *
 *   为什么是横向底栏而不是悬浮竖条：竖条经 Portal 到 body 后高度只能按视口
 *   近似封顶，仍会超出日志面板自身的上下边界（面板上下还有页头/输入框）；
 *   底栏是面板布局的一部分，天然不可能超出日志窗口，刻度再多也只是横向滚动。
 *
 *   交互：
 *     - 点击刻度：平滑滚动定位到该消息（定位后目标消息闪烁高亮）
 *     - 滚动联动：当前视口所在段的刻度高亮；激活刻度自动滚入本条可视区
 *     - 悬停预览：预览卡自刻度上方弹出（左右 clamp 在面板内，不遮计数徽标）
 */

import {useEffect, useRef, useState} from 'react';
import {User} from 'lucide-react';
import {cn} from '../lib/utils';

/** 跳转节点：一条用户消息的定位信息 */
export interface JumpAnchor {
    /** 在 LogViewer messages 数组中的原始下标（与 DOM data-jump-anchor 对应） */
    index: number;
    /** 消息内容（用于悬停摘要） */
    content: string;
    /** ISO 时间戳（可选，拼进摘要） */
    timestamp?: string;
}

interface MessageJumpBarProps {
    /** 用户消息锚点列表（按时间顺序） */
    anchors: JumpAnchor[];
    /** 当前高亮的锚点 index（可视区所在段） */
    activeIndex: number | null;
    /** 点击节点：滚动定位到对应消息 */
    onJump: (index: number) => void;
    /** 悬停节点（null = 离开）：供日志区同步高亮目标消息 */
    onHoverAnchor?: (index: number | null) => void;
}

/** 悬停预览的摘要长度上限 */
const PREVIEW_LIMIT = 120;

/** 预览卡宽度（w-56 = 224px，与定位 clamp 计算保持一致） */
const PREVIEW_WIDTH = 224;

/** 去掉 Markdown 装饰符生成纯文本预览 */
function previewText(content: string): string {
    return content
        .replace(/[#*`>_~|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, PREVIEW_LIMIT);
}

/** 悬停预览的定位信息（left 相对本条外层容器） */
interface HoverPreview {
    anchor: JumpAnchor;
    order: number;
    left: number;
}

export function MessageJumpBar({anchors, activeIndex, onJump, onHoverAnchor}: MessageJumpBarProps) {
    const [preview, setPreview] = useState<HoverPreview | null>(null);
    /** 外层容器（预览卡 left 定位基准，relative） */
    const wrapRef = useRef<HTMLDivElement | null>(null);
    /** 刻度横向滚动层 */
    const scrollRef = useRef<HTMLDivElement | null>(null);

    // 激活刻度变化（日志区滚动联动）→ 刻度自动滚入本条可视区。
    // 手动 scrollTo 而非 scrollIntoView：后者会连带滚动所有可滚祖先（日志区被带着滚）。
    useEffect(() => {
        const scroller = scrollRef.current;
        if (!scroller || activeIndex === null) return;
        const node = scroller.querySelector<HTMLDivElement>(`[data-node-index="${activeIndex}"]`);
        if (!node) return;
        const left = node.offsetLeft;
        const visible = left >= scroller.scrollLeft
            && left + node.offsetWidth <= scroller.scrollLeft + scroller.clientWidth;
        if (!visible) {
            scroller.scrollTo({
                left: left - scroller.clientWidth / 2 + node.offsetWidth / 2,
                behavior: 'smooth',
            });
        }
    }, [activeIndex]);

    /** 悬停刻度：预览卡自刻度上方弹出，左右 clamp 在面板内 */
    const handleNodeEnter = (event: React.MouseEvent<HTMLButtonElement>, anchor: JumpAnchor, order: number) => {
        const wrap = wrapRef.current;
        if (wrap) {
            const nodeRect = event.currentTarget.getBoundingClientRect();
            const wrapRect = wrap.getBoundingClientRect();
            const center = nodeRect.left - wrapRect.left + nodeRect.width / 2;
            const left = Math.min(
                Math.max(8, center - PREVIEW_WIDTH / 2),
                Math.max(8, wrapRect.width - PREVIEW_WIDTH - 8),
            );
            setPreview({anchor, order, left});
        }
        onHoverAnchor?.(anchor.index);
    };

    const handleNodeLeave = () => {
        setPreview(null);
        onHoverAnchor?.(null);
    };

    if (anchors.length === 0) return null;

    return (
        <div
            ref={wrapRef}
            className="relative flex items-center gap-2.5 border-t border-border/40 bg-muted/20 px-2.5 py-1 shrink-0"
            data-message-jumpbar
        >
            {/* 计数徽标（固定在最左，不随刻度滚动） */}
            <span
                className="flex items-center gap-1 text-[10px] text-muted-foreground select-none shrink-0"
                title={`共 ${anchors.length} 条用户消息`}
            >
                <User className="h-2.5 w-2.5"/>
                {anchors.length > 99 ? '99+' : anchors.length}
            </span>

            {/* 刻度区：消息多时内部横向滚动（全局细滚动条样式接管） */}
            <div ref={scrollRef} className="flex-1 min-w-0 overflow-x-auto overflow-y-hidden">
                <div className="flex items-end gap-1 h-5 w-max px-0.5">
                    {anchors.map((anchor, i) => {
                        const isActive = activeIndex === anchor.index;
                        return (
                            <div key={anchor.index} className="shrink-0" data-node-index={anchor.index}>
                                <button
                                    onClick={() => onJump(anchor.index)}
                                    onMouseEnter={(e) => handleNodeEnter(e, anchor, i)}
                                    onMouseLeave={handleNodeLeave}
                                    aria-label={`跳转到第 ${i + 1} 条用户消息`}
                                    title={`第 ${i + 1} 条用户消息`}
                                    className="group flex h-5 w-2.5 items-end justify-center rounded-sm hover:bg-accent/60 transition-colors"
                                >
                                    {/* 刻度线：激活态加高变蓝，悬停加高反馈点击区 */}
                                    <span
                                        className={cn(
                                            'w-1 rounded-full transition-all',
                                            isActive
                                                ? 'h-4 bg-blue-500 shadow-sm shadow-blue-500/30'
                                                : 'h-2 bg-muted-foreground/40 group-hover:h-3.5 group-hover:bg-muted-foreground',
                                        )}
                                    />
                                </button>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* 悬停预览卡：自刻度上方弹出（挂在横向滚动层外避免被裁剪） */}
            {preview && (
                <div
                    className="absolute bottom-full z-20 mb-1.5 w-56 max-w-[50vw] rounded-lg border border-border/70 bg-background shadow-lg p-2.5"
                    style={{left: preview.left}}
                >
                    <div className="flex items-center gap-1.5 mb-1">
                        <span className="flex items-center gap-1 rounded px-1 py-px text-[9px] font-medium bg-blue-500/15 text-blue-600 dark:text-blue-400">
                            <User className="h-2 w-2"/>
                            第 {preview.order + 1} 条
                        </span>
                        {preview.anchor.timestamp && (
                            <span className="text-[9px] text-muted-foreground">
                                {new Date(preview.anchor.timestamp).toLocaleTimeString()}
                            </span>
                        )}
                    </div>
                    <p className="text-[11px] leading-relaxed text-foreground/90 break-words line-clamp-4">
                        {previewText(preview.anchor.content) || '（空消息）'}
                    </p>
                    <p className="mt-1 text-[9px] text-muted-foreground">点击定位到该消息</p>
                </div>
            )}
        </div>
    );
}
