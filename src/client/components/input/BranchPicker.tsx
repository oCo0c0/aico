/**
 * @file BranchPicker.tsx
 * @description 输入框工具栏的 git 分支选择器（弹层交互镜像 ModelPicker：点击外部关闭、向上弹出）。
 *   - 按钮常显当前分支名；workspacePath 变化时拉取本地分支列表，请求失败（非 git 目录等）时整个组件隐藏；
 *   - 弹层列出全部本地分支，当前分支 Check 高亮；点击其他分支执行切换流程（切换中 busy 禁用列表）：
 *       1. GET git/status 无未提交改动 → 直接 POST git/checkout；
 *       2. 有改动 → confirm 询问（按改动数）→ POST git/stash（success:false 时提示并中止）→ POST git/checkout；
 *       3. checkout success:false → 弹层内红字展示 message（有 conflicts 一并截断列出）；
 *       成功后刷新分支列表并关闭弹层。
 *   - 错误红字保留到下次操作或关闭弹层；disabled 时按钮置灰并 title 提示（任务运行中禁止切换）。
 */

import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {AnimatePresence, motion} from 'framer-motion';
import {ArrowDownToLine, ArrowUpFromLine, Check, ChevronDown, GitBranch, Loader2} from 'lucide-react';
import {apiGet, apiPost} from '../../api';
import {cn} from '../../lib/utils';

/** GET /workspace/git/branches 响应（仅本地分支） */
interface GitBranchesResponse {
    branches: Array<{name: string; current: boolean; remote?: boolean; remoteRef?: string}>;
    current: string;
}

/** GET /workspace/git/status 响应（changes 非空即有未提交改动） */
interface GitStatusResponse {
    isGit: boolean;
    branch: string;
    changes: Array<{path: string; status: string; staged: boolean}>;
}

/** POST /workspace/git/checkout 响应（success:false 时附 message / conflicts） */
interface CheckoutResponse {
    success: boolean;
    branch?: string;
    conflicts?: string[];
    message?: string;
}

/** 弹层内错误（保留到下次操作或关闭弹层） */
interface PickerError {
    message: string;
    conflicts?: string[];
}

interface BranchPickerProps {
    /** 目标工作区路径；为空或非 git 目录（加载失败）时组件整体隐藏 */
    workspacePath?: string;
    /** 置灰并禁止打开/切换（如任务运行中） */
    disabled?: boolean;
}

export function BranchPicker({workspacePath, disabled}: BranchPickerProps) {
    const {t} = useTranslation();
    const [data, setData] = useState<GitBranchesResponse | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [open, setOpen] = useState(false);
    const [switching, setSwitching] = useState(false);
    const [error, setError] = useState<PickerError | null>(null);
    const [notice, setNotice] = useState<string | null>(null); // 操作成功提示（Pull/Push/新建结果）
    const [opRunning, setOpRunning] = useState<'pull' | 'push' | 'create' | null>(null);
    const [newBranchName, setNewBranchName] = useState('');
    const [newBranchBase, setNewBranchBase] = useState(''); // 基准分支（'' = 当前分支；可选本地/远程 ref）
    const [search, setSearch] = useState(''); // 分支搜索过滤（本地+远程分支名）
    const rootRef = useRef<HTMLDivElement>(null);

    // workspacePath 变化（或首次挂载）时拉取本地分支；失败（非 git 目录等）时隐藏组件
    useEffect(() => {
        if (!workspacePath) {
            setData(null);
            setLoadFailed(false);
            setOpen(false);
            return;
        }
        let cancelled = false;
        setData(null);
        setLoadFailed(false);
        setOpen(false);
        setError(null);
        apiGet<GitBranchesResponse>(`/workspace/git/branches?workspacePath=${encodeURIComponent(workspacePath)}`)
            .then((res) => {
                if (!cancelled) setData(res);
            })
            .catch(() => {
                if (!cancelled) setLoadFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, [workspacePath]);

    // 点击外部关闭（镜像 ModelPicker 的 ref + mousedown 模式）
    useEffect(() => {
        if (!open) return;
        const handler = (e: MouseEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [open]);

    // 分支实时性：外部（终端/IDE）切分支后按钮上的分支名要跟上——
    // 窗口重新聚焦时刷新（从终端切回必然触发 focus）+ 弹层打开时刷新一次
    useEffect(() => {
        if (!workspacePath) return;
        const onFocus = () => {
            if (document.visibilityState === 'visible') void loadBranches();
        };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onFocus);
        return () => {
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onFocus);
        };
    }, [workspacePath]);

    /** 刷新分支列表（含远程分支；切换/操作后调用；失败保留旧列表不打断弹层） */
    const loadBranches = async () => {
        if (!workspacePath) return;
        try {
            const res = await apiGet<GitBranchesResponse>(
                `/workspace/git/branches?workspacePath=${encodeURIComponent(workspacePath)}&includeRemote=1`);
            setData(res);
        } catch {
            // 静默：保留旧数据
        }
    };

    /** Pull / Push / 新建分支（IDEA 式快捷操作；结果与错误同弹层展示） */
    const runOp = async (op: 'pull' | 'push') => {
        if (!workspacePath || opRunning) return;
        setOpRunning(op);
        setError(null);
        setNotice(null);
        try {
            const result = await apiPost<{success: boolean; message?: string}>(
                `/workspace/git/${op}`, {workspacePath});
            if (result.success === false) {
                setError({message: result.message || t('common.chatInput.gitOpFailed')});
            } else {
                setNotice(result.message || t('common.chatInput.gitOpDone'));
                await loadBranches();
            }
        } catch (err) {
            setError({message: err instanceof Error ? err.message : t('common.chatInput.gitOpFailed')});
        } finally {
            setOpRunning(null);
        }
    };

    /** 新建分支（默认创建即切换；成功后刷新列表并保持弹层打开，方便连续操作） */
    const createBranch = async (name: string) => {
        if (!workspacePath || opRunning) return;
        setOpRunning('create');
        setError(null);
        setNotice(null);
        try {
            const result = await apiPost<{success: boolean; branch?: string; message?: string}>(
                '/workspace/git/branch-create', {workspacePath, name, base: newBranchBase || undefined});
            if (result.success === false) {
                setError({message: result.message || t('common.chatInput.gitOpFailed')});
            } else {
                setNewBranchName('');
                setNotice(t('common.chatInput.branchCreated', {name: result.branch ?? name}));
                await loadBranches();
            }
        } catch (err) {
            setError({message: err instanceof Error ? err.message : t('common.chatInput.gitOpFailed')});
        } finally {
            setOpRunning(null);
        }
    };

    /**
     * 切换分支：
     *   只把「已跟踪文件的变更」视为需要 stash 的改动（untracked 不会被 checkout 破坏，
     *   git 直接带过去——把未 add 的文件也算变更并提示 stash 是误导）；
     *   checkout 失败在弹层内红字提示（conflicts 截断列出），成功刷新列表并关闭弹层。
     */
    const switchBranch = async (target: string) => {
        if (!workspacePath || !data || switching || target === data.current) return;
        setSwitching(true);
        setError(null);
        try {
            const status = await apiGet<GitStatusResponse>(
                `/workspace/git/status?workspacePath=${encodeURIComponent(workspacePath)}`);
            const uncommitted = (status.changes ?? []).filter(c => c.status !== '?');
            if (uncommitted.length > 0) {
                const confirmed = window.confirm(
                    t('common.chatInput.branchDirtyConfirm', {count: uncommitted.length}));
                if (!confirmed) return;
                const stashResult = await apiPost<{success: boolean; message?: string}>('/workspace/git/stash', {
                    workspacePath,
                    message: `switch-branch: ${data.current} → ${target}`,
                });
                // 后端约定：stash 失败不抛错，返回 success:false
                if (stashResult.success === false) {
                    setError({message: t('common.chatInput.branchStashFailed')});
                    return;
                }
            }
            const result = await apiPost<CheckoutResponse>('/workspace/git/checkout', {
                workspacePath,
                branch: target,
            });
            if (result.success === false) {
                setError({
                    message: result.message || t('common.chatInput.branchSwitchFailed'),
                    conflicts: result.conflicts,
                });
                return;
            }
            await loadBranches();
            setOpen(false);
        } catch (err) {
            setError({
                message: err instanceof Error ? err.message : t('common.chatInput.branchSwitchFailed'),
            });
        } finally {
            setSwitching(false);
        }
    };

    if (!workspacePath || loadFailed || !data) return null;

    const current = data.current || data.branches.find(b => b.current)?.name || '';

    return (
        <div className="relative" ref={rootRef}>
            <button
                type="button"
                onClick={() => {
                    setError(null);
                    void loadBranches(); // 打开时刷新一次：弹层里永远看到当前真实的分支列表
                    setOpen(o => !o);
                }}
                disabled={disabled}
                title={disabled ? t('common.chatInput.branchDisabled') : current}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-popover/60 px-2 text-[11px]
                    font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors max-w-44
                    disabled:opacity-50"
            >
                <GitBranch className="h-3.5 w-3.5 shrink-0"/>
                <span className="truncate">{current || '—'}</span>
                <ChevronDown className="h-3 w-3 shrink-0"/>
            </button>
            <AnimatePresence>
                {open && (
                    <motion.div
                        initial={{opacity: 0, y: 4}}
                        animate={{opacity: 1, y: 0}}
                        exit={{opacity: 0, y: 4}}
                        transition={{duration: 0.15}}
                        className="absolute bottom-full mb-2 left-0 z-[500] w-72 rounded-lg border border-border bg-popover p-1 shadow-apple-lg"
                    >
                        {/* 快捷操作区（IDEA 式）：Pull / Push / 新建分支 */}
                        <div className="flex items-center gap-1 px-1 pt-1 pb-1.5">
                            <button
                                type="button"
                                disabled={opRunning !== null}
                                onClick={() => void runOp('pull')}
                                title={t('common.chatInput.gitPull')}
                                className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                            >
                                {opRunning === 'pull' ? <Loader2 className="h-3 w-3 animate-spin"/> : <ArrowDownToLine className="h-3 w-3"/>}
                                {t('common.chatInput.gitPull')}
                            </button>
                            <button
                                type="button"
                                disabled={opRunning !== null}
                                onClick={() => void runOp('push')}
                                title={t('common.chatInput.gitPush')}
                                className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                            >
                                {opRunning === 'push' ? <Loader2 className="h-3 w-3 animate-spin"/> : <ArrowUpFromLine className="h-3 w-3"/>}
                                {t('common.chatInput.gitPush')}
                            </button>
                        </div>
                        {/* 新建分支：基于分支选择（默认当前分支，可选本地/远程）+ 名字回车创建并切换 */}
                        <div className="flex items-center gap-1 px-1 pb-1">
                            <span className="shrink-0 text-[10px] text-muted-foreground/70">{t('common.chatInput.newBranchBasedOn')}</span>
                            <select
                                value={newBranchBase}
                                onChange={(e) => setNewBranchBase(e.target.value)}
                                className="h-6 min-w-0 flex-1 rounded-md border border-input bg-transparent px-1 text-[11px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            >
                                <option value="">{t('common.chatInput.newBranchBasedOnCurrent')}</option>
                                {data.branches.map((b) => (
                                    <option key={b.remoteRef ?? b.name} value={b.remoteRef ?? b.name}>
                                        {b.remote ? `${b.name} (${b.remoteRef})` : b.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="flex items-center gap-1 px-1 pb-1.5">
                            <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60"/>
                            <input
                                value={newBranchName}
                                onChange={(e) => setNewBranchName(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && newBranchName.trim()) {
                                        e.preventDefault();
                                        void createBranch(newBranchName.trim());
                                    }
                                }}
                                placeholder={t('common.chatInput.newBranchPlaceholder')}
                                className="h-6 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-[11px] outline-none placeholder:text-muted-foreground/50 focus-visible:ring-1 focus-visible:ring-ring"
                            />
                            <button
                                type="button"
                                disabled={!newBranchName.trim() || opRunning !== null}
                                onClick={() => void createBranch(newBranchName.trim())}
                                title={t('common.chatInput.newBranchCreate')}
                                className="inline-flex h-6 shrink-0 items-center rounded-md bg-primary px-2 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                            >
                                {opRunning === 'create' ? <Loader2 className="h-3 w-3 animate-spin"/> : t('common.chatInput.newBranchCreate')}
                            </button>
                        </div>
                        {/* 搜索过滤 */}
                        <div className="px-1 pb-1.5">
                            <input
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder={t('common.chatInput.branchSearchPlaceholder')}
                                className="h-6 w-full rounded-md border border-input bg-transparent px-2 text-[11px] outline-none placeholder:text-muted-foreground/50 focus-visible:ring-1 focus-visible:ring-ring"
                            />
                        </div>
                        <div className="mx-1 border-t border-border/60"/>
                        <div className="max-h-64 overflow-y-auto">
                            {(() => {
                                const q = search.trim().toLowerCase();
                                const match = (n: string) => !q || n.toLowerCase().includes(q);
                                const localBranches = data.branches.filter((b) => !b.remote && match(b.name));
                                const remoteBranches = data.branches.filter((b) => b.remote && match(b.name));
                                if (localBranches.length === 0 && remoteBranches.length === 0) {
                                    return <p className="px-2 py-2 text-[11px] text-muted-foreground">{t('common.chatInput.branchNoMatch')}</p>;
                                }
                                return (
                                    <>
                                        {/* 本地分支组 */}
                                        {localBranches.length > 0 && (
                                            <p className="px-2 pt-1 pb-0.5 text-[10px] uppercase tracking-wide text-muted-foreground/70">
                                                {t('common.chatInput.branchLocal')} ({localBranches.length})
                                            </p>
                                        )}
                                        {localBranches.map((b) => (
                                            <button
                                                key={b.name}
                                                type="button"
                                                onClick={() => void switchBranch(b.name)}
                                                disabled={switching}
                                                className={cn(
                                                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors disabled:opacity-50',
                                                    b.current
                                                        ? 'bg-accent text-foreground font-medium'
                                                        : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                                                )}
                                            >
                                                {b.current ? <Check className="h-3.5 w-3.5"/> : <span className="w-3.5"/>}
                                                <span className="truncate">{b.name}</span>
                                            </button>
                                        ))}
                                        {/* 远程分支组（点击 checkout 自动建本地跟踪分支） */}
                                        {remoteBranches.length > 0 && (
                                            <>
                                                <p className="px-2 pt-1.5 pb-0.5 text-[10px] uppercase tracking-wide text-muted-foreground/70">
                                                    {t('common.chatInput.branchRemote')} ({remoteBranches.length})
                                                </p>
                                                {remoteBranches.map((b) => (
                                                    <button
                                                        key={b.remoteRef ?? b.name}
                                                        type="button"
                                                        onClick={() => void switchBranch(b.name)}
                                                        disabled={switching}
                                                        title={`${t('common.chatInput.branchRemoteCheckout')} ${b.remoteRef ?? ''}`}
                                                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                                                    >
                                                        <span className="w-3.5"/>
                                                        <span className="truncate">{b.name}</span>
                                                        <span className="ml-auto shrink-0 text-[9px] text-muted-foreground/50">origin</span>
                                                    </button>
                                                ))}
                                            </>
                                        )}
                                    </>
                                );
                            })()}
                        </div>
                        {switching && (
                            <p className="flex items-center gap-1.5 px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">
                                <Loader2 className="h-3 w-3 shrink-0 animate-spin"/>
                                {t('common.chatInput.branchSwitching')}
                            </p>
                        )}
                        {/* 操作成功提示（Pull/Push/新建分支结果，下次操作或关闭弹层清除） */}
                        {notice && (
                            <div className="mt-1 border-t border-border/60 px-2 pt-1.5 pb-1 text-[11px] text-emerald-600">
                                <p className="break-all">{notice}</p>
                            </div>
                        )}
                        {/* 错误红字：保留到下次操作或关闭弹层 */}
                        {error && (
                            <div className="mt-1 border-t border-border/60 px-2 pt-1.5 pb-1 text-[11px] text-destructive">
                                <p className="break-all">{error.message}</p>
                                {!!error.conflicts?.length && (
                                    <ul className="mt-1 space-y-0.5">
                                        {error.conflicts.slice(0, 5).map(c => (
                                            <li key={c} className="truncate font-mono text-[10px] opacity-90" title={c}>{c}</li>
                                        ))}
                                        {error.conflicts.length > 5 && (
                                            <li className="text-[10px] opacity-70">…(+{error.conflicts.length - 5})</li>
                                        )}
                                    </ul>
                                )}
                            </div>
                        )}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
