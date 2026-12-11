/**
 * 桌面版更新提示条（仅 Electron 环境渲染）
 *
 * 状态驱动的左下角玻璃悬浮卡：
 * - downloading：**进度窗口卡**——版本号 + 进度条 + 速度 + 已下载/总量（可最小化为胶囊）
 * - downloaded：完整卡片「新版本已就绪」——立即重启安装 / 稍后（稍后不消失状态
 *   也不会丢：主进程 autoInstallOnAppQuit 兜底，退出时自动装）
 * - error：仅手动检查后的失败浮出，可关闭；静默轮询失败一律安静
 * 其余状态（checking/available/not-available）不渲染任何东西。
 * 安装动作走 adw:update-install IPC → 主进程 quitAndInstall（退出级联清理照旧）。
 * 注：quitAndInstall 之后应用已退出、NSIS 静默接管（设计如此，防向导卡死），
 * 安装执行期无应用内 UI；装完自动重启。
 */

import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import {Download, Minimize2, RefreshCw, X} from 'lucide-react';
import {formatBytes, formatSpeed} from '../../electron/update-support';
import {useDesktopUpdate} from '../hooks/useDesktopUpdate';

export function UpdateNotice() {
    const {t} = useTranslation();
    const {state, isDesktop, isManualCheck, install} = useDesktopUpdate();
    /** 「稍后」已点过：本会话不再弹安装卡片（状态不丢，退出时兜底安装） */
    const [dismissed, setDismissed] = useState(false);
    /** 手动检查的错误条是否被用户关掉 */
    const [errorClosed, setErrorClosed] = useState(false);
    /** 下载进度卡是否被用户最小化为胶囊 */
    const [progressMinimized, setProgressMinimized] = useState(false);

    if (!isDesktop) return null;

    // 下载中：进度窗口卡（进度条 + 速度 + 已下载/总量；可最小化为纯百分比胶囊）
    if (state.status === 'downloading') {
        if (progressMinimized) {
            return (
                <button
                    type="button"
                    className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-full border border-border/60 bg-card/90 px-3 py-1.5 text-xs text-muted-foreground shadow-lg backdrop-blur transition-colors hover:border-primary/40"
                    onClick={() => setProgressMinimized(false)}
                    title={t('update.restoreProgress')}
                >
                    <Download className="h-3.5 w-3.5 animate-pulse text-primary"/>
                    <span>{t('update.downloading', {percent: state.percent ?? 0})}</span>
                </button>
            );
        }
        return (
            <div className="fixed bottom-4 left-4 z-50 w-80 rounded-xl border border-border/60 bg-card/95 p-4 shadow-xl backdrop-blur">
                {/* 标题行 */}
                <div className="flex items-center gap-2.5">
                    <Download className="h-4 w-4 shrink-0 animate-pulse text-primary"/>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {t('update.progressTitle', {version: state.version ?? ''})}
                    </span>
                    <button
                        type="button"
                        className="shrink-0 text-muted-foreground/60 transition-colors hover:text-foreground"
                        onClick={() => setProgressMinimized(true)}
                        title={t('update.minimize')}
                    >
                        <Minimize2 className="h-3.5 w-3.5"/>
                    </button>
                </div>
                {/* 进度条 */}
                <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted/60">
                    <div
                        className="h-full rounded-full bg-primary transition-[width] duration-300"
                        style={{width: `${Math.min(100, Math.max(0, state.percent ?? 0))}%`}}
                    />
                </div>
                {/* 明细行：百分比 + 速度 + 已下载/总量 */}
                <div className="mt-2 flex items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
                    <span className="font-medium text-foreground">{state.percent ?? 0}%</span>
                    <span>{t('update.speed', {speed: formatSpeed(state.bytesPerSecond)})}</span>
                    <span className="ml-auto">
                        {formatBytes(state.transferred)} / {formatBytes(state.total)}
                    </span>
                </div>
            </div>
        );
    }

    // 下载完成：可安装卡片（点「稍后」后收起，不阻塞退出时的自动安装兜底）
    if (state.status === 'downloaded' && !dismissed) {
        return (
            <div className="fixed bottom-4 left-4 z-50 flex items-center gap-3 rounded-xl border border-border/60 bg-card/95 px-4 py-3 shadow-xl backdrop-blur">
                <Download className="h-4 w-4 shrink-0 text-primary"/>
                <div className="text-sm">
                    <div className="font-medium text-foreground">
                        {t('update.readyTitle', {version: state.version ?? ''})}
                    </div>
                    <div className="text-xs text-muted-foreground">{t('update.readyDesc')}</div>
                </div>
                <button
                    type="button"
                    className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                    onClick={install}
                >
                    {t('update.installNow')}
                </button>
                <button
                    type="button"
                    className="rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    onClick={() => setDismissed(true)}
                >
                    {t('update.later')}
                </button>
            </div>
        );
    }

    // 手动检查失败：可关闭的错误条（静默轮询失败 isManualCheck=false，不进这里）
    if (state.status === 'error' && isManualCheck && !errorClosed) {
        return (
            <div className="fixed bottom-4 left-4 z-50 flex max-w-sm items-center gap-2 rounded-xl border border-destructive/40 bg-card/95 px-4 py-3 text-xs text-muted-foreground shadow-xl backdrop-blur">
                <RefreshCw className="h-3.5 w-3.5 shrink-0 text-destructive"/>
                <span className="break-all">{t('update.error', {message: state.message ?? ''})}</span>
                <button type="button" onClick={() => setErrorClosed(true)} className="shrink-0 text-muted-foreground hover:text-foreground">
                    <X className="h-3.5 w-3.5"/>
                </button>
            </div>
        );
    }

    return null;
}
