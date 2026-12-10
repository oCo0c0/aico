/**
 * @file EnvironmentSection.tsx
 * @description 设置中心「环境体检」分区 —— AI 引擎与基础工具的就绪检测
 *
 * 面向「分发到别人电脑」的场景：裸机安装后一眼看清缺什么、去哪装。
 * - AI 执行引擎（三选一）：claude / codex / pi —— 任一可用即启用执行链路；
 * - 基础工具：node（MCP npx 服务器）/ git（工作区版本管理）；
 * - 检测事实来自 GET /api/system/env-check（服务端 spawn --version），
 *   标签/用途/安装指引由本组件 i18n 映射（服务端保持语言中立）。
 *
 * 视觉：就绪度 Hero（大号分数 + 环形进度 + 就绪引擎 chips）+ 检测项两列卡片网格。
 */
import {useCallback, useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {Bot, CheckCircle2, ChevronRight, CircleAlert, ExternalLink, MonitorCheck, RefreshCw, Wrench} from 'lucide-react';
import {cn} from '../../lib/utils';
import {apiGet} from '../../api';
import {SectionHeader} from './SectionHeader';

/** 检测项定义（id 对应服务端 checks 键） */
interface CheckDef {
    id: 'claude' | 'codex' | 'pi' | 'node' | 'git';
    group: 'engine' | 'base';
    labelKey: string;
    purposeKey: string;
    guide: string;
}

const CHECK_DEFS: CheckDef[] = [
    {id: 'claude', group: 'engine', labelKey: 'settings.env.claude', purposeKey: 'settings.env.purposeClaude', guide: 'https://docs.anthropic.com/en/docs/claude-code/overview'},
    {id: 'codex', group: 'engine', labelKey: 'settings.env.codex', purposeKey: 'settings.env.purposeCodex', guide: 'https://developers.openai.com/codex/cli/'},
    {id: 'pi', group: 'engine', labelKey: 'settings.env.pi', purposeKey: 'settings.env.purposePi', guide: 'https://github.com/earendil-works/pi-coding-agent'},
    {id: 'node', group: 'base', labelKey: 'settings.env.node', purposeKey: 'settings.env.purposeNode', guide: 'https://nodejs.org/zh-cn/download'},
    {id: 'git', group: 'base', labelKey: 'settings.env.git', purposeKey: 'settings.env.purposeGit', guide: 'https://git-scm.com/downloads'},
];

type CheckResult = {installed: boolean; version: string};
type EnvCheckResponse = {platform: string; checks: Record<string, CheckResult>};

/** 就绪度 Hero：大号分数 + 环形进度 + 引擎 chips */
function ReadinessHero({
    ready, total, engineNames, checking, onRecheck,
}: {
    ready: number;
    total: number;
    engineNames: string[];
    checking: boolean;
    onRecheck: () => void;
}) {
    const {t} = useTranslation();
    const pct = total > 0 ? Math.round((ready / total) * 100) : 0;
    const ok = ready > 0 && engineNames.length > 0;
    const circumference = 2 * Math.PI * 26; // r=26

    return (
        <div
            className={cn(
                'relative overflow-hidden rounded-2xl p-5 ring-1 ring-inset transition-colors',
                ok ? 'bg-emerald-500/[0.06] ring-emerald-500/20' : 'bg-amber-500/[0.06] ring-amber-500/20',
            )}
        >
            {/* 背景光晕 */}
            <div
                className={cn(
                    'pointer-events-none absolute -right-8 -top-10 h-40 w-40 rounded-full blur-3xl',
                    ok ? 'bg-emerald-500/20' : 'bg-amber-500/20',
                )}
            />
            <div className="flex items-center gap-5">
                {/* 环形就绪度 */}
                <div className="relative h-16 w-16 shrink-0">
                    <svg className="h-16 w-16 -rotate-90">
                        <circle cx="32" cy="32" r="26" fill="none" className="stroke-muted/25" strokeWidth="4"/>
                        <circle
                            cx="32"
                            cy="32"
                            r="26"
                            fill="none"
                            className={cn('transition-all duration-700', ok ? 'stroke-emerald-500' : 'stroke-amber-500')}
                            strokeWidth="4"
                            strokeLinecap="round"
                            strokeDasharray={circumference}
                            strokeDashoffset={circumference - (pct / 100) * circumference}
                        />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                        <span className={cn('text-base font-bold tabular-nums leading-none', ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400')}>
                            {ready}
                            <span className="text-muted-foreground/60 text-[10px] font-medium">/{total}</span>
                        </span>
                    </div>
                </div>
                <div className="min-w-0 flex-1">
                    <p className={cn('text-sm font-semibold', ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400')}>
                        {ok ? t('settings.env.ready', {names: engineNames.join(' / ')}) : t('settings.env.notReady')}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {engineNames.length > 0 ? engineNames.map((name) => (
                            <span
                                key={name}
                                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
                            >
                                <span className="h-1 w-1 rounded-full bg-emerald-500"/>
                                {name}
                            </span>
                        )) : (
                            <p className="text-xs text-muted-foreground">{t('settings.env.notReadyHint')}</p>
                        )}
                    </div>
                </div>
                <button
                    type="button"
                    className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent disabled:opacity-50"
                    onClick={onRecheck}
                    disabled={checking}
                >
                    <RefreshCw className={cn('h-3.5 w-3.5', checking && 'animate-spin')}/>
                    {checking ? t('settings.env.checking') : t('settings.env.recheck')}
                </button>
            </div>
        </div>
    );
}

/** 单个检测项卡片：状态图标 + 名称/版本 + 用途 + 安装入口 */
function CheckCard({def, result}: {def: CheckDef; result: CheckResult | undefined}) {
    const {t} = useTranslation();
    const installed = result?.installed === true;
    return (
        <div
            className={cn(
                'group flex flex-col gap-2 rounded-xl border p-3.5 transition-all duration-200 hover:border-primary/30',
                installed ? 'border-border/50 bg-card/40' : 'border-border/40 bg-muted/20',
            )}
        >
            <div className="flex items-center gap-2.5">
                {installed
                    ? <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500"/>
                    : <CircleAlert className="h-5 w-5 shrink-0 text-muted-foreground/40"/>}
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium">{t(def.labelKey)}</p>
                        {installed && result?.version && (
                            <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                                v{result.version}
                            </span>
                        )}
                    </div>
                </div>
                {installed ? (
                    <span className="shrink-0 self-start rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                        {t('settings.env.installed')}
                    </span>
                ) : (
                    <a
                        href={def.guide}
                        target="_blank"
                        rel="noreferrer"
                        className="flex shrink-0 self-start items-center gap-1 rounded-lg border border-border/60 px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors group-hover:border-primary/40 group-hover:text-primary"
                    >
                        {t('settings.env.installGuide')}
                        <ExternalLink className="h-3 w-3"/>
                    </a>
                )}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground/90">{t(def.purposeKey)}</p>
        </div>
    );
}

/** 检测组标题 */
function GroupTitle({icon: Icon, title, hint}: {icon: typeof Bot; title: string; hint: string}) {
    return (
        <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                <Icon className="h-3.5 w-3.5"/>
            </span>
            <div>
                <p className="text-sm font-semibold">{title}</p>
                <p className="text-[11px] text-muted-foreground/80">{hint}</p>
            </div>
        </div>
    );
}

/**
 * 环境体检分区
 */
export function EnvironmentSection() {
    const {t} = useTranslation();
    const [data, setData] = useState<EnvCheckResponse | null>(null);
    const [checking, setChecking] = useState(false);

    const run = useCallback(async () => {
        setChecking(true);
        try {
            setData(await apiGet<EnvCheckResponse>('/system/env-check'));
        } catch { /* 检测失败保留上次结果 */ }
        setChecking(false);
    }, []);

    // 挂载自动检测一次
    useEffect(() => {
        void run();
    }, [run]);

    const readyCount = CHECK_DEFS.filter((d) => data?.checks[d.id]?.installed).length;
    const engineNames = CHECK_DEFS
        .filter((d) => d.group === 'engine')
        .filter((d) => data?.checks[d.id]?.installed)
        .map((d) => t(d.labelKey));

    return (
        <div className="h-full overflow-y-auto p-6">
            <div className="mx-auto max-w-3xl space-y-5">
                <SectionHeader
                    icon={MonitorCheck}
                    title={t('settings.env.title')}
                    description={t('settings.env.subtitle')}
                />

                {/* 就绪度 Hero */}
                <ReadinessHero
                    ready={readyCount}
                    total={CHECK_DEFS.length}
                    engineNames={engineNames}
                    checking={checking}
                    onRecheck={() => void run()}
                />

                {/* AI 执行引擎（三选一） */}
                <section className="space-y-3">
                    <GroupTitle icon={Bot} title={t('settings.env.engineTitle')} hint={t('settings.env.engineHint')}/>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {CHECK_DEFS.filter((d) => d.group === 'engine').map((def) => (
                            <CheckCard key={def.id} def={def} result={data?.checks[def.id]}/>
                        ))}
                    </div>
                </section>

                {/* 基础工具 */}
                <section className="space-y-3">
                    <GroupTitle icon={Wrench} title={t('settings.env.baseTitle')} hint={t('settings.env.baseHint')}/>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {CHECK_DEFS.filter((d) => d.group === 'base').map((def) => (
                            <CheckCard key={def.id} def={def} result={data?.checks[def.id]}/>
                        ))}
                    </div>
                </section>

                {/* 底部提示：数据口径 */}
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/60">
                    <ChevronRight className="h-3 w-3"/>
                    {t('settings.env.platformNote', {platform: data?.platform ?? '—'})}
                </p>
            </div>
        </div>
    );
}
