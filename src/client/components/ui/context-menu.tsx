/**
 * @file context-menu.tsx
 * @description 通用右键上下文菜单（列表项右键操作的基础组件）。
 *
 * 用法：页面持 `{x, y, items} | null` 状态，列表项 onContextMenu 里
 * `e.preventDefault(); setMenu({x: e.clientX, y: e.clientY, items: [...]})`。
 *
 * 行为约定（对齐主流桌面应用右键菜单）：
 *   - Esc / 点击菜单外 / 右键别处 / 窗口滚动 → 关闭
 *   - 菜单项点击后自动关闭
 *   - 溢出翻转：右缘/下缘放不下时向左/向上展开
 *   - 分隔线（separator）、危险项（danger 红色）、禁用项（disabled 灰显不响应）
 *   - Portal 到 body + fixed 定位：不受祖先 transform/backdrop-filter/overflow 影响
 */

import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {LucideIcon} from 'lucide-react';
import {cn} from '../../lib/utils';

/** 单个菜单项（separator 用字面量） */
export type ContextMenuItem =
    | {
          label: string;
          icon?: LucideIcon;
          onClick: () => void;
          /** 危险操作（删除等）：红色高亮 */
          danger?: boolean;
          disabled?: boolean;
      }
    | 'separator';

export interface ContextMenuState {
    x: number;
    y: number;
    items: ContextMenuItem[];
}

/** 预估尺寸（用于溢出翻转；菜单实际渲染后按实测位置校正） */
const EST_WIDTH = 200;
const EST_HEIGHT = 36;

/** 计算菜单出现坐标：右/下缘溢出时向左/上翻转，留 8px 边距 */
export function menuPositionFor(x: number, y: number): {x: number; y: number} {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return {
        x: x + EST_WIDTH > vw - 8 ? Math.max(8, x - EST_WIDTH) : x,
        y: y + EST_HEIGHT > vh - 8 ? Math.max(8, y - EST_HEIGHT) : y,
    };
}

export function ContextMenu({state, onClose}: {state: ContextMenuState; onClose: () => void}) {
    const ref = useRef<HTMLDivElement | null>(null);
    const [pos, setPos] = useState(() => menuPositionFor(state.x, state.y));

    // 渲染后按实测尺寸精确校正（预估翻转 + 实测兜底，双保险）
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const {width, height} = el.getBoundingClientRect();
        setPos((p) => ({
            x: Math.min(p.x, window.innerWidth - width - 8),
            y: Math.min(p.y, window.innerHeight - height - 8),
        }));
    }, [state.items]);

    // Esc / 点击外部 / 右键外部 / 滚轮 关闭（capture 滚轮覆盖内层滚动区）
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        const handlePointerDown = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) onClose();
        };
        const handleWheel = () => onClose();
        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('mousedown', handlePointerDown, true);
        window.addEventListener('contextmenu', handlePointerDown, true);
        window.addEventListener('wheel', handleWheel, {passive: true, capture: true});
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('mousedown', handlePointerDown, true);
            window.removeEventListener('contextmenu', handlePointerDown, true);
            window.removeEventListener('wheel', handleWheel, {capture: true, passive: true} as EventListenerOptions);
        };
    }, [onClose]);

    return createPortal(
        <div
            ref={ref}
            className="fixed z-[200] min-w-[160px] rounded-lg border border-border/70 bg-popover/95 backdrop-blur-md shadow-xl py-1 select-none"
            style={{left: pos.x, top: pos.y}}
            role="menu"
            onContextMenu={(e) => e.preventDefault()}
        >
            {state.items.map((item, i) =>
                item === 'separator' ? (
                    <div key={`sep-${i}`} className="my-1 h-px bg-border/60"/>
                ) : (
                    <button
                        key={item.label}
                        role="menuitem"
                        disabled={item.disabled}
                        onClick={() => {
                            if (item.disabled) return;
                            onClose();
                            item.onClick();
                        }}
                        className={cn(
                            'flex w-full items-center gap-2 px-3 py-1.5 text-xs text-left transition-colors',
                            item.disabled
                                ? 'cursor-not-allowed text-muted-foreground/40'
                                : item.danger
                                  ? 'text-destructive hover:bg-destructive/10'
                                  : 'text-foreground hover:bg-accent',
                        )}
                    >
                        {item.icon && <item.icon className={cn('h-3.5 w-3.5 shrink-0', !item.danger && 'text-muted-foreground')}/>}
                        <span className="truncate">{item.label}</span>
                    </button>
                ),
            )}
        </div>,
        document.body,
    );
}
