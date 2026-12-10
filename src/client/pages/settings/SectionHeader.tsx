/**
 * @file SectionHeader.tsx
 * @description 设置中心统一的分区页头 —— 图标瓦片 + 标题 + 副标题 + 右侧动作区。
 *
 * 所有设置分区（环境体检 / 模型供应商 / MCP / Skills / 数据）复用本组件，
 * 保证整个设置中心的视觉节奏一致：瓦片 40px 圆角、标题 tracking-tight、
 * 副标题 muted、动作按钮贴右对齐。
 */

import type {ReactNode} from 'react';
import type {LucideIcon} from 'lucide-react';
import {cn} from '../../lib/utils';

export function SectionHeader({
    icon: Icon,
    title,
    description,
    actions,
    className,
}: {
    /** 分区图标（瓦片内展示） */
    icon: LucideIcon;
    /** 分区标题 */
    title: string;
    /** 副标题 / 说明（可选） */
    description?: string;
    /** 右侧动作区（按钮等，可选） */
    actions?: ReactNode;
    /** 自定义类名 */
    className?: string;
}) {
    return (
        <div className={cn('flex items-start gap-3.5', className)}>
            <div
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-inset ring-primary/20">
                <Icon className="h-5 w-5"/>
            </div>
            <div className="min-w-0 flex-1 pt-0.5">
                <h2 className="text-base font-semibold tracking-tight text-foreground">{title}</h2>
                {description && (
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
                )}
            </div>
            {actions && <div className="flex shrink-0 items-center gap-2 pt-0.5">{actions}</div>}
        </div>
    );
}
