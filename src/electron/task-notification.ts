/**
 * @module task-notification
 * @description 桌面端任务完成系统通知（对齐 Orca 的 agent-task-complete 语义）
 *
 * 为什么走主进程 `electron.Notification` 而不是渲染进程 `new Notification()`：
 * - Windows 上 Electron 渲染进程的 Web Notification 走 Chromium 的「站点通知」通道，
 *   未安装/未注册 AppUserModelID 的进程会被系统静默吞掉（旧实现因此对 Electron 直接跳过）；
 * - 主进程 Notification 走 WinRT toast，配合 electron-builder 安装版写入的
 *   AppUserModelID（appId = com.along.aico）可稳定弹出，托盘隐藏/窗口最小化时同样可达。
 *
 * 投递策略（与 Orca notification-delivery-service 对齐）：
 * - 窗口可见且聚焦 → 不打扰（suppressWhenFocused）；
 * - 窗口隐藏到托盘 / 最小化 / 失焦 → 投递系统通知；窗口不可见时同时给托盘「注意力」提示
 *   （Windows: flashFrame 任务栏闪烁，窗口聚焦或 5s 后停止；macOS: dock bounce）；
 * - 点击通知 → 恢复并聚焦主窗口。
 */

import {app, Notification, type BrowserWindow} from 'electron';

/** 通知请求（渲染进程经 IPC 发来） */
export interface TaskNotificationRequest {
    /** completed / failed / aborted */
    status: string;
    /** 任务名（通知正文） */
    taskName?: string;
}

/** 投递结果 */
export type TaskNotificationOutcome = 'delivered' | 'suppressed-focus' | 'not-supported' | 'failed';

/** 通知请求 + 投递所需的环境依赖（由 main.ts 注入，便于单测） */
export interface DeliverDeps {
    getMainWindow: () => BrowserWindow | null;
    /** 托盘气泡兑底（Windows tray.displayBalloon；无托盘时 undefined） */
    balloon?: (title: string, body: string) => void;
    /** 是否为未安装运行（dev / portable）：toast 可能被系统静默吞掉，需气泡兑底 */
    unpackaged?: boolean;
}

/** 状态 → 标题文案（中文，与渲染进程 utils/notification.ts 保持一致） */
const STATUS_TITLE: Record<string, string> = {
    completed: '任务执行成功',
    failed: '任务执行失败',
    aborted: '任务已中止',
};

/** 任务栏闪烁自动停止时限 */
const ATTENTION_FLASH_MS = 5_000;

/** 纯函数：决定是否投递（窗口态以布尔注入，不依赖 Electron，可单测） */
export function shouldDeliver(opts: {isVisible: boolean; isFocused: boolean}): boolean {
    // 窗口可见且聚焦 = 用户正盯着，不打扰（Orca suppressWhenFocused 同语义）
    return !(opts.isVisible && opts.isFocused);
}

/** 纯函数：组装通知标题/正文 */
export function buildNotification(req: TaskNotificationRequest): {title: string; body: string} {
    const head = STATUS_TITLE[req.status] ?? '任务已结束';
    return {
        title: 'Aico',
        body: req.taskName ? `${head}：${req.taskName}` : head,
    };
}

/** 当前闪烁 token：每次开始注意力提示递增，停止时只认最新一次（防旧计时器误关新一轮闪烁） */
let attentionToken = 0;

/** 窗口获得焦点时停止任务栏闪烁（main.ts 在 win 'focus' 事件调用） */
export function stopAttention(win: BrowserWindow | null): void {
    attentionToken++;
    if (process.platform === 'win32' && win && !win.isDestroyed()) {
        try {
            win.flashFrame(false);
        } catch {
            // 忽略
        }
    }
}

/** 给不可见窗口加「注意力」提示（Windows 任务栏闪烁 / macOS dock 弹跳） */
function drawAttention(win: BrowserWindow): void {
    const token = ++attentionToken;
    try {
        if (process.platform === 'win32') {
            // flashFrame 对隐藏窗口无效：先从托盘 show（不抢焦点），再闪烁
            if (!win.isVisible()) win.showInactive();
            win.flashFrame(true);
            setTimeout(() => {
                if (token === attentionToken) stopAttention(win);
            }, ATTENTION_FLASH_MS).unref?.();
        } else if (process.platform === 'darwin') {
            app.dock?.bounce('informational');
        }
    } catch {
        // 平台不支持时忽略
    }
}

/**
 * 纯函数：toast 之外是否需要托盘气泡兑底。
 *
 * Windows 的 WinRT toast 要求进程绑定已注册的 AppUserModelID（安装版由 electron-builder 写入
 * 开始菜单快捷方式自动关联）。dev（`electron .`）与 portable 绿色版没有快捷方式，toast 会被
 * 系统静默吞掉且无任何错误回调（Orca 为此做了 probeDelivery）；这里按运行形态直接判定：
 * 未打包 / portable 一律补一发 tray.displayBalloon（不依赖 AID），打包安装版只走 toast 避免双弹。
 */
export function needsBalloonFallback(deps: Pick<DeliverDeps, 'unpackaged'>): boolean {
    return process.platform === 'win32' && deps.unpackaged === true;
}

/**
 * 投递任务完成通知（主进程）。
 * @returns 投递结果；不抛异常
 */
export function deliverTaskNotification(
    req: TaskNotificationRequest,
    deps: DeliverDeps,
): TaskNotificationOutcome {
    if (!Notification.isSupported()) return 'not-supported';
    const win = deps.getMainWindow();
    const alive = !!win && !win.isDestroyed();
    const isVisible = alive && win.isVisible() && !win.isMinimized();
    const isFocused = alive && win.isFocused();
    if (!shouldDeliver({isVisible, isFocused})) return 'suppressed-focus';

    const {title, body} = buildNotification(req);
    // 未安装运行：先发托盘气泡（可靠），再尝试 toast（可能被吞，无副作用）
    if (needsBalloonFallback(deps) && deps.balloon) {
        try {
            deps.balloon(title, body);
        } catch {
            // 气泡失败不影响后续
        }
    }
    try {
        const n = new Notification({
            title,
            body,
            urgency: req.status === 'failed' ? 'critical' : 'normal',
            silent: true,
        });
        n.on('click', () => {
            const w = deps.getMainWindow();
            if (!w || w.isDestroyed()) return;
            if (w.isMinimized()) w.restore();
            w.show();
            w.focus();
            if (process.platform === 'darwin') app.focus({steal: true});
            n.close();
        });
        n.show();
    } catch {
        return 'failed';
    }

    if (!isVisible && win && !win.isDestroyed()) drawAttention(win);
    return 'delivered';
}
