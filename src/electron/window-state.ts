/**
 * 主窗口状态持久化（Electron userData/settings.json 的 windowState 键）
 *
 * 记忆用户上次调整后的窗口大小/位置/最大化状态，启动时恢复。
 * 与 closeBehavior（tray-settings.ts）同文件合并写，互不覆盖。
 *
 * 读取零异常：文件缺失/损坏/字段非法一律回退 null（调用方使用默认尺寸居中）。
 */

import {readFileSync, writeFileSync, mkdirSync} from 'fs';
import {join} from 'path';

/** 窗口正常态矩形 + 最大化标记（fullscreen 不在记忆范围：本应用未启用） */
export interface WindowState {
    x: number;
    y: number;
    width: number;
    height: number;
    maximized: boolean;
}

/** 矩形（screen.Display['bounds'] 的结构子集，纯函数化便于单测） */
export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** 与 BrowserWindow 的 minWidth/minHeight 保持一致（main.ts createWindow） */
export const MIN_WIDTH = 960;
export const MIN_HEIGHT = 600;

const SETTINGS_FILE = 'settings.json';

const isFiniteNumber = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v);

/**
 * 读取窗口状态；任何异常/字段非法返回 null（调用方回退默认 1440×900 居中）。
 * 尺寸低于最小约束按最小值钳制（显示器换了更小的也不至于开不出来）。
 */
export function loadWindowState(userDataDir: string): WindowState | null {
    try {
        const raw = JSON.parse(readFileSync(join(userDataDir, SETTINGS_FILE), 'utf8')) as {
            windowState?: Partial<WindowState>;
        };
        const s = raw.windowState;
        if (!s || !isFiniteNumber(s.x) || !isFiniteNumber(s.y)) return null;
        if (!isFiniteNumber(s.width) || !isFiniteNumber(s.height)) return null;
        return {
            x: Math.round(s.x),
            y: Math.round(s.y),
            width: Math.max(MIN_WIDTH, Math.round(s.width)),
            height: Math.max(MIN_HEIGHT, Math.round(s.height)),
            maximized: s.maximized === true,
        };
    } catch {
        return null;
    }
}

/** 保存窗口状态（合并写，不覆盖同文件其他键） */
export function saveWindowState(userDataDir: string, state: WindowState): void {
    const file = join(userDataDir, SETTINGS_FILE);
    let current: Record<string, unknown> = {};
    try {
        current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
        // 文件缺失/损坏 → 全新写入
    }
    mkdirSync(userDataDir, {recursive: true});
    writeFileSync(file, JSON.stringify({...current, windowState: state}, null, 2));
}

const intersects = (a: Rect, b: Rect): boolean =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * 保存的窗口位置当前是否仍落在可见屏幕上（与任一显示器有交集即可）。
 *
 * 场景：用户在办公室外接显示器上把窗口拖到副屏，回家拔掉显示器后启动——
 * 没有此校验窗口会恢复到不存在的屏幕上，看起来"应用打不开"。
 * 判定取交集而非完全包含：尊重用户贴屏幕边缘摆放的习惯。
 * 不可见时调用方回退默认位置（居中），大小仍可恢复。
 */
export function isBoundsVisible(state: WindowState, displayBounds: Rect[]): boolean {
    return displayBounds.some((d) => intersects(state, d));
}
