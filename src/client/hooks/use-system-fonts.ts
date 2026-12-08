/**
 * @file use-system-fonts.ts
 * @description 枚举本机已安装字体族（Local Font Access API）
 *
 * 数据源：Chromium 的 queryLocalFonts（Chromium 103+ / Electron 22+）。
 * 权限行为按环境自动适配：
 *   - 桌面版（Electron）：默认批准，无任何弹窗（Electron 未设置 permission
 *     handler 时放行全部权限请求）；
 *   - 浏览器 Chrome/Edge（含 pnpm dev 调试）：首次调用弹一次「读取本机字体」
 *     权限提示，允许后可用（拒绝则维持仅内置选项）；
 *   - Firefox/Safari：API 不存在，静默降级为仅内置选项。
 *
 * 规范要求 transient activation（用户手势）——挂载时的无手势调用可能被拒，
 * 故暴露 refresh() 供下拉的 pointerdown（天然手势上下文）重试；两路共享
 * 同一 promise，任何一路成功即写入模块级缓存（字体安装状态在应用生命周期
 * 内基本不变，缓存避免重复枚举）。
 */

import {useCallback, useEffect, useState} from 'react';

/** FontData（lib.dom 未收录 Local Font Access API，自行声明的结构子集） */
interface LocalFontData {
    readonly family: string;
}

declare global {
    interface Window {
        queryLocalFonts?: (options?: {postscriptNames: string[]}) => Promise<LocalFontData[]>;
    }
}

/** 排序去重（localeCompare 本地化排序：中文环境按拼音序，西文按字母序） */
export function normalizeFontList(list: string[]): string[] {
    return [...new Set(list.filter((f) => typeof f === 'string' && f.trim() !== ''))].sort((a, b) =>
        a.localeCompare(b, 'zh'),
    );
}

/** 模块级缓存（跨组件实例共享；null = 尚未成功枚举过） */
let cached: string[] | null = null;
/** 进行中的枚举 promise（挂载尝试与手势重试共享，防并发重复枚举） */
let pending: Promise<string[]> | null = null;

function enumerateSystemFonts(): Promise<string[]> {
    if (cached) return Promise.resolve(cached);
    if (typeof window.queryLocalFonts !== 'function') {
        // Firefox/Safari 等不支持该 API：恒为空（调用方降级为仅内置选项）
        return Promise.resolve([]);
    }
    if (!pending) {
        pending = window
            .queryLocalFonts()
            .then((fonts) => {
                cached = normalizeFontList(fonts.map((f) => f.family));
                return cached;
            })
            .finally(() => {
                pending = null;
            });
    }
    return pending;
}

/**
 * 本机系统字体族列表（桌面版；Web 模式恒为空数组）。
 * 挂载时异步尝试一次；若被 transient activation 检查拒绝（列表为空），
 * 由下拉的 pointerdown 手势调 refresh() 重试。
 */
export function useSystemFonts(): {fonts: string[]; refresh: () => void} {
    const [fonts, setFonts] = useState<string[]>(cached ?? []);

    useEffect(() => {
        if (cached) return;
        let cancelled = false;
        enumerateSystemFonts()
            .then((list) => {
                if (!cancelled && list.length > 0) setFonts(list);
            })
            .catch(() => {
                // 无手势被拒等：等 refresh() 在手势上下文重试
            });
        return () => {
            cancelled = true;
        };
    }, []);

    /** 用户手势上下文重试（下拉 pointerdown；已成功时为幂等 no-op） */
    const refresh = useCallback(() => {
        if (cached) return;
        enumerateSystemFonts()
            .then((list) => {
                if (list.length > 0) setFonts(list);
            })
            .catch(() => {
                // 仍失败则维持仅内置选项
            });
    }, []);

    return {fonts, refresh};
}
