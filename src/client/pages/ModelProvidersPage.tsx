/**
 * @file ModelProvidersPage.tsx
 * @description 模型供应商配置管理页面（v2 视觉重做）
 *
 * 布局：SectionHeader 页头（刷新/新增）→ pi 原生提示条 → 左侧供应商卡片列表
 * + 右侧内容区（三种态：预设画廊 / 表单 / 空态）。
 *
 * 新建流程以「预设画廊」为第一屏（v2 能力显性化）：点击预设卡片预填
 * kind/协议/端点并进入表单；「手动配置」进入空白表单。
 *
 * 功能（与 v1 完全一致）：
 * - 查看所有已配置供应商（脱敏视图，API Key 仅显示掩码）
 * - 手动新增 / 编辑 / 删除供应商
 * - 连通性测试（复用 POST /model-providers/models/fetch，只探测不写任何配置）
 * - 模型拉取（候选带元数据种子）+ 逐模型元数据编辑（上下文窗口/定价）
 * - 默认模型标记（ModelPicker 下拉置顶展示）
 */

import {useState, useEffect, useCallback} from 'react';
import {useTranslation} from 'react-i18next';
import {apiGet, apiPost, apiDelete} from '../api';
import {useAppStore} from '../stores/app-store';
import {cn} from '../lib/utils';
import {Button} from '../components/ui/button';
import {Input} from '../components/ui/input';
import {Card, CardContent} from '../components/ui/card';
import {Badge} from '../components/ui/badge';
import {
    Plus,
    Trash2,
    RefreshCw,
    Loader2,
    Save,
    X,
    AlertCircle,
    Bot,
    Terminal,
    Sparkles,
    Cpu,
    Server,
    KeyRound,
    Star,
    PlugZap,
    Settings2,
    Globe,
    Gauge,
    SlidersHorizontal,
    ArrowLeft,
    PenLine,
    Coins,
    ChevronDown,
} from 'lucide-react';
import type {
    SafeModelProviderRecord,
    ModelProviderKind,
    ModelProviderSource,
    ModelEntry,
    ProviderPreset,
    ModelProvidersListResponse,
    ModelsFetchResponse,
    UpsertResponse,
} from '../types/model-provider-types';
import type {CostAggregation} from '../../types/cost-analytics';
import {SectionHeader} from './settings/SectionHeader';
import {PresetGallery} from './settings/model-providers/PresetGallery';
import {
    ModelMetaEditor,
    draftToEntry,
    entryToDraft,
    type ModelMetaDraft,
} from './settings/model-providers/ModelMetaEditor';

/** 供应商种类对应的图标组件 */
const KIND_ICONS: Record<ModelProviderKind, typeof Bot> = {
    claude: Bot,
    codex: Terminal,
    pi: Sparkles,
    custom: Cpu,
};

/** 来源徽章配置 */
const SOURCE_BADGE: Record<ModelProviderSource, { variant: 'default' | 'secondary' | 'outline'; labelKey: string }> = {
    external: {variant: 'outline', labelKey: 'modelProviders.sourceExternal'},
    manual: {variant: 'default', labelKey: 'modelProviders.sourceManual'},
    builtin: {variant: 'secondary', labelKey: 'modelProviders.sourceBuiltin'},
};

/** 供应商类型选项 */
const KIND_OPTIONS: { value: ModelProviderKind; label: string }[] = [
    {value: 'claude', label: 'Claude'},
    {value: 'codex', label: 'Codex'},
    {value: 'pi', label: 'Pi'},
    {value: 'custom', label: 'Custom'},
];

/** 协议分段选项（'' = 自动，按 kind 推断） */
const PROTOCOL_OPTIONS: { value: string; label: string; hint: string }[] = [
    {value: '', label: '自动', hint: '按类型推断'},
    {value: 'anthropic', label: 'anthropic', hint: 'Claude 引擎直连'},
    {value: 'openai-compat', label: 'openai-compat', hint: '内置 agent 引擎直连'},
    {value: 'pi-native', label: 'pi-native', hint: 'pi 凭据注入'},
];

/** 新增/编辑表单的初始状态（v2：模型元数据走 modelMeta draft，models 文本区废除） */
function emptyForm() {
    return {
        id: '',
        kind: 'custom' as ModelProviderKind,
        label: '',
        enabled: true,
        apiKey: '',
        baseUrl: '',
        protocol: '',
        defaultModel: '',
        modelMeta: {} as Record<string, ModelMetaDraft>,
        env: '',
    };
}

/** 表单分区容器：小图标瓦片 + 标题 + 副标题 + 右侧动作 */
function FormSection({
    icon: Icon,
    title,
    hint,
    actions,
    children,
}: {
    icon: typeof Bot;
    title: string;
    hint?: string;
    actions?: React.ReactNode;
    children: React.ReactNode;
}) {
    return (
        <section className="space-y-3 rounded-xl glass-card p-4">
            <div className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground">
                    <Icon className="h-3.5 w-3.5"/>
                </span>
                <div className="min-w-0 flex-1">
                    <h4 className="text-sm font-medium">{title}</h4>
                    {hint && <p className="text-[11px] text-muted-foreground/80">{hint}</p>}
                </div>
                {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
            </div>
            {children}
        </section>
    );
}

/**
 * 模型供应商配置管理页面
 */
export default function ModelProvidersPage() {
    const {t} = useTranslation();
    // pi 引擎的原生检测结果（启动时 detect 拉取）：供应商/凭证由 pi 体系自管
    const piMeta = useAppStore((s) => s.piMeta);
    // 保存/删除后同步刷新全局 Provider 目录与档位缓存：新加的模型在模型选择器/顶栏即时可见
    const refreshProviderCatalog = useAppStore((s) => s.refreshProviderCatalog);
    const fetchAvailableModels = useAppStore((s) => s.fetchAvailableModels);

    // 列表状态（外部配置导入已移除：CLI 侧配置由各引擎隔离层首次使用时播种）
    const [providers, setProviders] = useState<SafeModelProviderRecord[]>([]);
    const [configFile, setConfigFile] = useState<string>('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    // 编辑状态
    const [editing, setEditing] = useState<SafeModelProviderRecord | null>(null);
    const [creating, setCreating] = useState(false);
    // 新建流程的预设画廊态：true = 显示预设画廊（第一屏）；选择预设/点「手动配置」后进入表单
    const [galleryMode, setGalleryMode] = useState(true);
    const [saving, setSaving] = useState(false);
    const [form, setForm] = useState(emptyForm());

    // 模型拉取状态（候选只供挑选，不自动写配置；v2：带元数据种子）
    const [fetchingModels, setFetchingModels] = useState(false);
    const [modelCandidates, setModelCandidates] = useState<ModelEntry[]>([]);
    // 当前展开元数据编辑器的模型 id（chip 内切换）
    const [metaExpanded, setMetaExpanded] = useState<string | null>(null);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [modelInput, setModelInput] = useState('');

    // 连通性测试状态（复用 POST /model-providers/models/fetch，只探测不写任何配置）
    const [testingForm, setTestingForm] = useState(false); // 表单“测试连接”进行中
    const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
    const [testingId, setTestingId] = useState<string | null>(null); // 列表项测试中的供应商 id

    // 成本概览（agent-executions tokenUsage 按供应商聚合；拉取失败静默隐藏卡片）
    const [costData, setCostData] = useState<CostAggregation | null>(null);
    const [costExpanded, setCostExpanded] = useState(false);

    /** 拉取供应商列表 */
    const fetchProviders = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await apiGet<ModelProvidersListResponse>('/model-providers');
            setProviders(data.providers);
            setConfigFile(data.file);
            // 同步刷新全局 Provider 目录与档位/模型列表：此前 providerCatalog 只在应用启动
            // 拉一次，这里保存的新模型对模型选择器不可见直到刷新页面
            await refreshProviderCatalog();
            await fetchAvailableModels();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to fetch providers');
        } finally {
            setLoading(false);
        }
    }, [refreshProviderCatalog, fetchAvailableModels]);

    // 首次加载：拉取供应商列表 + 成本概览（不再检测/导入外部 CLI 配置）
    useEffect(() => {
        fetchProviders();
        apiGet<CostAggregation>('/analytics/cost?limit=200')
            .then((d) => setCostData(d))
            .catch(() => setCostData(null));
    }, [fetchProviders]);

    /** 进入新增模式（预设画廊为第一屏） */
    const startCreate = () => {
        setCreating(true);
        setEditing(null);
        setForm(emptyForm());
        setGalleryMode(true);
    };

    /** 进入编辑模式 */
    const startEdit = (provider: SafeModelProviderRecord) => {
        setCreating(false);
        setEditing(provider);
        setForm({
            id: provider.id,
            kind: provider.kind,
            label: provider.label,
            enabled: provider.enabled,
            apiKey: '', // 编辑时留空 = 不修改
            baseUrl: provider.baseUrl ?? '',
            protocol: provider.protocol ?? '',
            defaultModel: provider.defaultModel ?? '',
            modelMeta: Object.fromEntries(
                (provider.models ?? []).map((m) => [m.id, entryToDraft(m)]),
            ),
            env: Object.entries(provider.env ?? {})
                .map(([k, v]) => `${k}=${v}`)
                .join('\n'),
        });
        setMetaExpanded(null);
    };

    /** 取消编辑/新增 */
    const cancelForm = () => {
        setCreating(false);
        setEditing(null);
        setForm(emptyForm());
        setModelCandidates([]);
        setFetchError(null);
        setModelInput('');
        setTestResult(null);
        setMetaExpanded(null);
        setGalleryMode(true);
    };

    /** 更新表单单个字段 */
    const setField = <K extends keyof ReturnType<typeof emptyForm>>(
        key: K,
        value: ReturnType<typeof emptyForm>[K],
    ) => {
        setForm((prev) => ({...prev, [key]: value}));
    };

    /** 解析 env 文本（每行 KEY=VALUE） */
    const parseEnv = (envStr: string): Record<string, string> => {
        const env: Record<string, string> = {};
        envStr.split('\n').filter(Boolean).forEach((line) => {
            const idx = line.indexOf('=');
            if (idx > 0) env[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        });
        return env;
    };

    // --- 模型列表（chip 编辑 + 端点拉取；v2：modelMeta 承载元数据） ---
    const modelsList = Object.keys(form.modelMeta);
    /** 添加模型：entry 带元数据种子时直接进 draft */
    const addModel = (entry: ModelEntry) => {
        if (entry.id && !modelsList.includes(entry.id)) {
            setField('modelMeta', {...form.modelMeta, [entry.id]: entryToDraft(entry)});
        }
    };
    const removeModel = (id: string) => {
        if (form.defaultModel === id) setField('defaultModel', ''); // 移除的是默认模型时清空标记，避免悬空引用
        const next = {...form.modelMeta};
        delete next[id];
        setField('modelMeta', next);
        if (metaExpanded === id) setMetaExpanded(null);
    };
    /** 点击星标切换“设为默认模型”（单选语义：再次点击取消） */
    const toggleDefaultModel = (id: string) => {
        setField('defaultModel', form.defaultModel === id ? '' : id);
    };

    /** 切换类型时预填 id/label（仅新增且用户未自定义时） */
    const handleKindChange = (kind: ModelProviderKind) => {
        setField('kind', kind);
        if (creating) {
            const opt = KIND_OPTIONS.find((k) => k.value === kind);
            if (!form.id.trim()) setField('id', kind);
            if (!form.label.trim() && opt) setField('label', opt.label);
        }
    };

    /** 预设选择：预填 kind/protocol/baseUrl/label/id（pi 预设规约 id=pi:<provider>）并进入表单 */
    const applyPreset = (preset: ProviderPreset) => {
        setField('kind', preset.kind);
        setField('protocol', preset.protocol);
        setField('baseUrl', preset.baseUrl);
        if (!form.label.trim()) setField('label', preset.label);
        if (creating && !form.id.trim() && preset.kind === 'pi') setField('id', `pi:${preset.id}`);
        setGalleryMode(false);
    };

    /** 用表单当前凭据（未保存也可）向端点拉取模型清单；失败就地展示，可手填 */
    const fetchModels = async () => {
        setFetchingModels(true);
        setFetchError(null);
        try {
            const resp = await apiPost<ModelsFetchResponse>('/model-providers/models/fetch', {
                apiKey: form.apiKey.trim() || undefined,
                baseUrl: form.baseUrl.trim() || undefined,
                kind: form.kind,
                id: editing?.id,
            });
            setModelCandidates(resp.models ?? []);
            if ((resp.models ?? []).length === 0) setFetchError(t('modelProviders.fetchEmpty'));
        } catch (err) {
            setFetchError(err instanceof Error ? err.message : 'Failed to fetch');
            setModelCandidates([]);
        } finally {
            setFetchingModels(false);
        }
    };

    /** 用表单当前凭据（未保存也可）测试连通性：复用 models/fetch 端点，只探测不写配置 */
    const testConnection = async () => {
        setTestingForm(true);
        setTestResult(null);
        try {
            const resp = await apiPost<ModelsFetchResponse>('/model-providers/models/fetch', {
                apiKey: form.apiKey.trim() || undefined,
                baseUrl: form.baseUrl.trim() || undefined,
                kind: form.kind,
                id: editing?.id,
            });
            setTestResult({
                ok: true,
                message: t('modelProviders.testOk', {count: resp.models?.length ?? 0}),
            });
        } catch (err) {
            setTestResult({
                ok: false,
                message: err instanceof Error ? err.message : t('modelProviders.testFail'),
            });
        } finally {
            setTestingForm(false);
        }
    };

    /** 用已保存配置的凭据测试列表中某个供应商：不传 key，由后端回退到已存凭据 */
    const testProvider = async (provider: SafeModelProviderRecord) => {
        setTestingId(provider.id);
        setError(null);
        setNotice(null);
        try {
            const resp = await apiPost<ModelsFetchResponse>('/model-providers/models/fetch', {
                baseUrl: provider.baseUrl || undefined,
                kind: provider.kind,
                id: provider.id,
            });
            setNotice(
                t('modelProviders.testOkNamed', {name: provider.label, count: resp.models?.length ?? 0}),
            );
        } catch (err) {
            setError(
                t('modelProviders.testFailNamed', {
                    name: provider.label,
                    message: err instanceof Error ? err.message : t('modelProviders.testFail'),
                }),
            );
        } finally {
            setTestingId(null);
        }
    };

    /** 保存（新增/编辑） */
    const handleSave = async () => {
        const id = form.id.trim();
        if (!id) {
            setError(t('modelProviders.idRequired'));
            return;
        }

        setSaving(true);
        setError(null);
        try {
            const payload = {
                id,
                kind: form.kind,
                label: form.label.trim() || id,
                enabled: form.enabled,
                apiKey: form.apiKey.trim() || undefined,
                baseUrl: form.baseUrl.trim() || undefined,
                protocol: form.protocol.trim() || undefined,
                defaultModel: form.defaultModel.trim() || undefined,
                models: Object.values(form.modelMeta).map(draftToEntry),
                env: parseEnv(form.env),
                // 经页面保存 = 手动维护：source 置为 manual，
                // 避免重启时 auto-import 把 ~/.claude/settings.json 等外部配置覆盖回用户修改前的值
                source: 'manual',
            };
            await apiPost<UpsertResponse>('/model-providers', payload);
            cancelForm();
            await fetchProviders();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to save');
        } finally {
            setSaving(false);
        }
    };

    /** 删除供应商 */
    const handleDelete = async (provider: SafeModelProviderRecord) => {
        if (!confirm(t('modelProviders.deleteConfirm', {name: provider.label}))) return;
        try {
            await apiDelete(`/model-providers/${encodeURIComponent(provider.id)}`);
            if (editing?.id === provider.id) cancelForm();
            await fetchProviders();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to delete');
        }
    };

    /** chip 元数据内联摘要（已配置时显示：200k · $3/$15） */
    const metaSummary = (id: string): string | null => {
        const d = form.modelMeta[id];
        if (!d) return null;
        const parts: string[] = [];
        if (d.contextWindow) parts.push(`${(Number(d.contextWindow) / 1000).toFixed(0)}k`);
        if (d.inputPerM && d.outputPerM) parts.push(`$${d.inputPerM}/$${d.outputPerM}`);
        return parts.length > 0 ? parts.join(' · ') : null;
    };

    return (
        <div className="p-6 h-full flex flex-col">
            {/* 错误横幅 */}
            {error && (
                <div
                    className="mb-4 flex items-start gap-3 rounded-xl border border-destructive/50 bg-destructive/10 p-3">
                    <AlertCircle className="h-4 w-4 text-destructive mt-0.5 flex-shrink-0"/>
                    <p className="text-sm text-destructive">{error}</p>
                    <button type="button" onClick={() => setError(null)}
                            className="ml-auto text-muted-foreground hover:text-foreground">
                        <X className="h-3.5 w-3.5"/>
                    </button>
                </div>
            )}

            {/* 提示横幅 */}
            {notice && (
                <div
                    className="mb-4 flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3">
                    <span className="h-4 w-4 mt-0.5 flex-shrink-0 text-emerald-500">✓</span>
                    <p className="text-sm text-emerald-600">{notice}</p>
                    <button type="button" onClick={() => setNotice(null)}
                            className="ml-auto text-muted-foreground hover:text-foreground">
                        <X className="h-3.5 w-3.5"/>
                    </button>
                </div>
            )}

            {/* 页头 */}
            <SectionHeader
                icon={Cpu}
                title={t('pageTitle.modelProviders')}
                description={t('modelProviders.subtitle')}
                actions={
                    <>
                        <Button variant="outline" size="sm" onClick={fetchProviders} disabled={loading}
                                title={t('common.refresh')}>
                            {loading ? <Loader2 className="h-4 w-4 animate-spin"/> : <RefreshCw className="h-4 w-4"/>}
                        </Button>
                        <Button size="sm" onClick={startCreate}>
                            <Plus className="h-4 w-4 mr-1"/>
                            {t('modelProviders.add')}
                        </Button>
                    </>
                }
            />

            {/* Pi 原生供应商提示条（只读）：pi 引擎的供应商/凭证由 pi 体系自管 */}
            <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-border/40 bg-muted/20 px-3.5 py-2">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-muted-foreground"/>
                <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                    {t('modelProviders.piNativeTitle')}
                </span>
                <span className="hidden truncate text-[11px] text-muted-foreground/60 lg:inline">
                    {t('modelProviders.piNativeHint')}
                </span>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                    {(piMeta?.availableProviders || []).length === 0 ? (
                        <span className="text-[11px] text-muted-foreground/60">{t('modelProviders.piNativeNone')}</span>
                    ) : (
                        piMeta!.availableProviders.slice(0, 6).map((p) => (
                            <span
                                key={p}
                                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-600 dark:text-emerald-400"
                                title="~/.pi/agent/auth.json 或环境变量已配置"
                            >
                                <span className="h-1 w-1 rounded-full bg-emerald-500"/>
                                {p}
                            </span>
                        ))
                    )}
                </div>
            </div>

            {/* 成本概览卡（API 可达即显示；空数据时展示说明，避免功能不可见） */}
            {costData && (
                <div className="mt-3 rounded-xl border border-border/40 glass-card p-4">
                    {costData.totals.executions === 0 ? (
                        /* 空状态：还没有带用量数据的执行 */
                        <div className="flex items-center gap-3">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground/60">
                                <Coins className="h-4 w-4"/>
                            </span>
                            <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium text-muted-foreground">{t('modelProviders.costTitle')}</p>
                                <p className="mt-0.5 text-[11px] text-muted-foreground/70">{t('modelProviders.costEmpty')}</p>
                            </div>
                        </div>
                    ) : (
                    <>
                    <div
                        className="flex cursor-pointer items-center gap-3 select-none"
                        onClick={() => setCostExpanded((v) => !v)}
                    >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                            <Coins className="h-4 w-4"/>
                        </span>
                        <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-2">
                                <span className="text-sm font-semibold">{t('modelProviders.costTitle')}</span>
                                <span className="text-[11px] text-muted-foreground">
                                    {t('modelProviders.costWindow', {count: costData.window.aggregated})}
                                </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-muted-foreground/80">
                                {(costData.totals.inputTokens / 1000).toFixed(0)}k in · {(costData.totals.outputTokens / 1000).toFixed(0)}k out
                                {costData.totals.cacheReadTokens > 0 && ` · ${(costData.totals.cacheReadTokens / 1000).toFixed(0)}k cache`}
                            </p>
                        </div>
                        <div className="shrink-0 text-right">
                            {costData.totals.costUsd !== undefined ? (
                                <span className="text-lg font-bold tabular-nums tracking-tight text-foreground">
                                    ${costData.totals.costUsd.toFixed(2)}
                                </span>
                            ) : (
                                <span className="text-xs text-muted-foreground">{t('modelProviders.costNoPricing')}</span>
                            )}
                            <ChevronDown className={cn('ml-1 inline h-4 w-4 text-muted-foreground/50 transition-transform', costExpanded && 'rotate-180')}/>
                        </div>
                    </div>
                    {/* 展开区：按供应商分列条形 */}
                    {costExpanded && (
                        <div className="mt-3.5 space-y-2 border-t border-border/40 pt-3">
                            {costData.byProvider.map((row) => {
                                const pct = costData.totals.costUsd && row.costUsd !== undefined
                                    ? Math.max(2, Math.round((row.costUsd / costData.totals.costUsd) * 100))
                                    : null;
                                return (
                                    <div key={row.providerId} className="space-y-1">
                                        <div className="flex items-center gap-2 text-xs">
                                            <span className="min-w-0 flex-1 truncate font-medium">{row.label}</span>
                                            <span className="tabular-nums text-muted-foreground">
                                                {row.executions} {t('modelProviders.costExecUnit')}
                                            </span>
                                            <span className="w-20 text-right tabular-nums">
                                                {row.costUsd !== undefined ? `$${row.costUsd.toFixed(4)}` : '—'}
                                            </span>
                                        </div>
                                        {/* 占比条（有成本数据时） */}
                                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/50">
                                            <div
                                                className={cn('h-full rounded-full', row.hasPricing ? 'bg-primary/70' : 'bg-muted-foreground/30')}
                                                style={{width: pct !== null ? `${pct}%` : '100%'}}
                                            />
                                        </div>
                                        {!row.hasPricing && (
                                            <p className="text-[10px] text-muted-foreground/60">{t('modelProviders.costRowNoPricing')}</p>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                    </>
                    )}
                </div>
            )}

            {/* 主体：列表 + 右侧内容 */}
            <div className="flex-1 flex gap-4 min-h-0 mt-4">
                {/* 左侧供应商列表 */}
                <div className="w-[300px] flex flex-col flex-shrink-0">
                    <div className="flex items-center justify-between mb-2.5 px-0.5">
                        <span className="text-xs font-medium text-muted-foreground">
                            {t('modelProviders.providers')}
                            <span className="ml-1.5 tabular-nums text-muted-foreground/60">{providers.length}</span>
                        </span>
                        <span className="text-[11px] text-muted-foreground/50" title={configFile}>
                            {configFile ? t('modelProviders.configFileLabel') : ''}
                        </span>
                    </div>
                    <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                        {loading && (
                            <div className="flex items-center justify-center py-8">
                                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground"/>
                            </div>
                        )}
                        {!loading && providers.length === 0 && (
                            <div className="flex flex-col items-center justify-center py-10 gap-2.5">
                                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/40">
                                    <Server className="h-6 w-6 text-muted-foreground/40"/>
                                </span>
                                <p className="text-xs text-muted-foreground text-center leading-relaxed">
                                    {t('modelProviders.noProviders')}
                                </p>
                                <Button size="sm" variant="outline" onClick={startCreate}>
                                    <Plus className="h-3.5 w-3.5 mr-1"/>
                                    {t('modelProviders.add')}
                                </Button>
                            </div>
                        )}
                        {providers.map((provider) => {
                            const sourceBadge = SOURCE_BADGE[provider.source] ?? SOURCE_BADGE.manual;
                            const selected = editing?.id === provider.id;
                            return (
                                <Card
                                    key={provider.id}
                                    className={cn(
                                        'group cursor-pointer border transition-all duration-200 hover:border-primary/40 hover:shadow-sm',
                                        selected && 'border-primary/60 ring-1 ring-primary/20',
                                    )}
                                    onClick={() => startEdit(provider)}
                                >
                                    <CardContent className="p-3.5">
                                        {/* 标题行：品牌瓦片 + 名称 + 启用状态点 */}
                                        <div className="flex items-center gap-3">
                                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/25 to-primary/5 text-sm font-bold text-primary ring-1 ring-inset ring-primary/15">
                                                {(provider.label || provider.id).charAt(0).toUpperCase()}
                                            </span>
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="text-sm font-medium truncate">
                                                        {provider.label}
                                                    </span>
                                                    <span
                                                        className={cn(
                                                            'h-2 w-2 shrink-0 rounded-full',
                                                            provider.enabled ? 'bg-emerald-500' : 'bg-muted-foreground/30',
                                                        )}
                                                        title={provider.enabled ? t('modelProviders.on') : t('modelProviders.off')}
                                                    />
                                                </div>
                                                <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-muted-foreground/80">
                                                    <span className="rounded bg-muted/70 px-1 font-mono text-[10px]">
                                                        {provider.protocol ?? provider.kind}
                                                    </span>
                                                    <span className="tabular-nums">
                                                        {t('modelProviders.modelCount', {count: provider.models.length})}
                                                    </span>
                                                    {provider.defaultModel && (
                                                        <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400"/>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                        {/* key / baseUrl 行 */}
                                        <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
                                            <KeyRound className="h-3 w-3 shrink-0"/>
                                            {provider.hasApiKey
                                                ? <span className="font-mono truncate">{provider.apiKeyMasked}</span>
                                                : <span>{t('modelProviders.noApiKey')}</span>
                                            }
                                        </div>
                                        {provider.baseUrl && (
                                            <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground/60">
                                                {provider.baseUrl}
                                            </p>
                                        )}
                                        {/* 操作行：hover 显现（测试连接 / 删除） */}
                                        <div className="mt-2.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="h-7 w-7"
                                                title={t('modelProviders.testConnection')}
                                                disabled={testingId === provider.id}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    testProvider(provider);
                                                }}
                                            >
                                                {testingId === provider.id
                                                    ? <Loader2 className="h-3.5 w-3.5 animate-spin"/>
                                                    : <PlugZap className="h-3.5 w-3.5"/>}
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="h-7 w-7 text-destructive hover:text-destructive"
                                                title={t('common.delete')}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    handleDelete(provider);
                                                }}
                                            >
                                                <Trash2 className="h-3.5 w-3.5"/>
                                            </Button>
                                            <span className="ml-auto">
                                                <Badge variant={sourceBadge.variant} className="text-[9px]">
                                                    {t(sourceBadge.labelKey)}
                                                </Badge>
                                            </span>
                                        </div>
                                    </CardContent>
                                </Card>
                            );
                        })}
                    </div>
                </div>

                {/* 右侧内容区：预设画廊（新建第一屏）/ 表单 / 空态 */}
                <div className="flex-1 min-w-0">
                    {creating && galleryMode ? (
                        /* ── 预设画廊：新建第一屏 ── */
                        <Card className="h-full overflow-y-auto">
                            <div className="p-5">
                                <div className="flex items-center gap-2.5 mb-4">
                                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                                        <Sparkles className="h-3.5 w-3.5"/>
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <h3 className="text-sm font-semibold">{t('modelProviders.presetGalleryTitle')}</h3>
                                        <p className="text-[11px] text-muted-foreground">
                                            {t('modelProviders.presetGalleryHint')}
                                        </p>
                                    </div>
                                    <Button variant="outline" size="sm" onClick={() => setGalleryMode(false)}>
                                        <PenLine className="h-3.5 w-3.5 mr-1"/>
                                        {t('modelProviders.presetManual')}
                                    </Button>
                                </div>
                                <PresetGallery onPick={applyPreset}/>
                            </div>
                        </Card>
                    ) : (creating || editing) ? (
                        /* ── 表单 ── */
                        <Card className="h-full overflow-y-auto">
                            <div className="p-5">
                                <div className="flex items-center gap-2.5 mb-5">
                                    {creating && (
                                        <Button variant="ghost" size="icon" className="h-7 w-7"
                                                onClick={() => setGalleryMode(true)}
                                                title={t('modelProviders.presetBack')}>
                                            <ArrowLeft className="h-4 w-4"/>
                                        </Button>
                                    )}
                                    <h3 className="text-sm font-medium">
                                        {creating
                                            ? t('modelProviders.addTitle')
                                            : t('modelProviders.editTitle', {name: editing?.label ?? editing?.id})}
                                    </h3>
                                </div>
                                <div className="space-y-5">
                                    {/* ── 分区：基础信息 ── */}
                                    <FormSection
                                        icon={Cpu}
                                        title={t('modelProviders.sectionBasic')}
                                        hint={t('modelProviders.sectionBasicHint')}
                                    >
                                        {/* 类型：按钮组（视觉选择器） */}
                                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                                            {KIND_OPTIONS.map((k) => {
                                                const KindIcon = KIND_ICONS[k.value];
                                                const active = form.kind === k.value;
                                                return (
                                                    <button
                                                        key={k.value}
                                                        type="button"
                                                        onClick={() => handleKindChange(k.value)}
                                                        className={cn(
                                                            'flex flex-col items-center gap-1.5 rounded-lg border px-2 py-2.5 text-xs transition-colors',
                                                            active
                                                                ? 'border-primary bg-primary/10 font-medium text-primary'
                                                                : 'border-border text-muted-foreground hover:border-primary/40 hover:text-foreground',
                                                        )}
                                                    >
                                                        <KindIcon className="h-4 w-4"/>
                                                        {k.label}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        {/* pi 类型引导：供应商与凭证以 pi 原生体系为准 */}
                                        {form.kind === 'pi' && (
                                            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-600">
                                                <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0"/>
                                                <p>{t('modelProviders.piCompatHint')}</p>
                                            </div>
                                        )}
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <div>
                                                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                                    {t('modelProviders.id')}
                                                </label>
                                                <Input
                                                    value={form.id}
                                                    onChange={(e) => setField('id', e.target.value)}
                                                    disabled={!!editing}
                                                    placeholder="my-provider"
                                                    className="font-mono"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                                    {t('modelProviders.label')}
                                                </label>
                                                <Input
                                                    value={form.label}
                                                    onChange={(e) => setField('label', e.target.value)}
                                                    placeholder={t('modelProviders.labelPlaceholder')}
                                                />
                                            </div>
                                        </div>
                                        {/* API 协议：分段选择器（'' = 自动按 kind 推断） */}
                                        <div>
                                            <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                                {t('modelProviders.protocolLabel')}
                                            </label>
                                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                                {PROTOCOL_OPTIONS.map((opt) => {
                                                    const active = form.protocol === opt.value;
                                                    return (
                                                        <button
                                                            key={opt.value || 'auto'}
                                                            type="button"
                                                            onClick={() => setField('protocol', opt.value)}
                                                            className={cn(
                                                                'rounded-lg border px-2.5 py-2 text-left transition-colors',
                                                                active
                                                                    ? 'border-primary bg-primary/10 text-primary'
                                                                    : 'border-border text-muted-foreground hover:border-primary/40 hover:text-foreground',
                                                            )}
                                                        >
                                                            <span className={cn('block text-xs font-medium', active && 'text-primary')}>
                                                                {opt.label}
                                                            </span>
                                                            <span className="block text-[10px] text-muted-foreground/70">
                                                                {opt.hint}
                                                            </span>
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    </FormSection>

                                    {/* ── 分区：连接 ── */}
                                    <FormSection
                                        icon={Globe}
                                        title={t('modelProviders.sectionConnection')}
                                        hint={t('modelProviders.sectionConnectionHint')}
                                        actions={
                                            <Button variant="outline" size="sm" onClick={testConnection} disabled={testingForm}>
                                                {testingForm
                                                    ? <Loader2 className="h-4 w-4 mr-1 animate-spin"/>
                                                    : <PlugZap className="h-4 w-4 mr-1"/>}
                                                {testingForm ? t('modelProviders.testing') : t('modelProviders.testConnection')}
                                            </Button>
                                        }
                                    >
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <div>
                                                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                                    {t('modelProviders.apiKey')}
                                                </label>
                                                <Input
                                                    type="password"
                                                    value={form.apiKey}
                                                    onChange={(e) => setField('apiKey', e.target.value)}
                                                    placeholder={editing
                                                        ? t('modelProviders.apiKeyEditPlaceholder')
                                                        : t('modelProviders.apiKeyPlaceholder')}
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                                    {t('modelProviders.baseUrl')}
                                                    <span className="ml-1 font-normal text-muted-foreground/60">
                                                        ({t('modelProviders.optional')})
                                                    </span>
                                                </label>
                                                <Input
                                                    value={form.baseUrl}
                                                    onChange={(e) => setField('baseUrl', e.target.value)}
                                                    placeholder="https://api.deepseek.com"
                                                    className="font-mono"
                                                />
                                            </div>
                                        </div>
                                        {/* 测试连接结果（就近展示） */}
                                        {testResult && (
                                            <div
                                                className={cn(
                                                    'flex items-start gap-2 rounded-lg border p-2.5 text-xs',
                                                    testResult.ok
                                                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600'
                                                        : 'border-destructive/50 bg-destructive/10 text-destructive',
                                                )}
                                            >
                                                {testResult.ok
                                                    ? <span className="mt-px flex-shrink-0">✓</span>
                                                    : <AlertCircle className="h-3.5 w-3.5 mt-px flex-shrink-0"/>}
                                                <p>{testResult.message}</p>
                                            </div>
                                        )}
                                    </FormSection>

                                    {/* ── 分区：模型 ── */}
                                    <FormSection
                                        icon={Gauge}
                                        title={t('modelProviders.sectionModels')}
                                        hint={t('modelProviders.sectionModelsHint')}
                                        actions={
                                            <Button variant="outline" size="sm" onClick={fetchModels} disabled={fetchingModels}>
                                                {fetchingModels
                                                    ? <Loader2 className="h-4 w-4 mr-1 animate-spin"/>
                                                    : <Sparkles className="h-4 w-4 mr-1"/>}
                                                {fetchingModels
                                                    ? t('modelProviders.fetchingModels')
                                                    : t('modelProviders.fetchModels')}
                                            </Button>
                                        }
                                    >
                                        {fetchError && (
                                            <p className="text-xs text-destructive">{fetchError}</p>
                                        )}
                                        {/* 候选模型（端点返回，点击切换选中；v2 带元数据种子徽标） */}
                                        {modelCandidates.length > 0 && (
                                            <div className="rounded-lg border border-border/60 bg-muted/20 p-2.5">
                                                <p className="text-[11px] text-muted-foreground mb-1.5">
                                                    {t('modelProviders.candidatesHint')}
                                                </p>
                                                <div className="flex flex-wrap gap-1.5">
                                                    {modelCandidates.map((m) => {
                                                        const picked = modelsList.includes(m.id);
                                                        return (
                                                            <button
                                                                key={m.id}
                                                                type="button"
                                                                onClick={() => (picked ? removeModel(m.id) : addModel(m))}
                                                                title={m.contextWindow
                                                                    ? t('modelProviders.candidateMetaHint', {
                                                                        window: (m.contextWindow / 1000).toFixed(0) + 'k',
                                                                    })
                                                                    : m.id}
                                                                className={cn(
                                                                    'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-xs transition-colors',
                                                                    picked
                                                                        ? 'border-primary bg-primary/10 text-primary'
                                                                        : 'border-border text-muted-foreground hover:border-primary/40 hover:text-foreground',
                                                                )}
                                                            >
                                                                {m.id}
                                                                {m.contextWindow && (
                                                                    <span className="rounded-full bg-muted px-1.5 text-[10px] font-sans text-muted-foreground">
                                                                        {(m.contextWindow / 1000).toFixed(0)}k
                                                                    </span>
                                                                )}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        )}
                                        {/* 已选模型 chips（v2：元数据内联摘要 + 可展开编辑器） */}
                                        <div className="space-y-1.5">
                                            <div className="flex flex-wrap items-center gap-1.5 min-h-[2rem]">
                                                {modelsList.length === 0 && (
                                                    <span className="text-xs text-muted-foreground/60">
                                                        {t('modelProviders.noModelsSelected')}
                                                    </span>
                                                )}
                                                {modelsList.map((m) => {
                                                    const summary = metaSummary(m);
                                                    return (
                                                        <span
                                                            key={m}
                                                            className={cn(
                                                                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-xs',
                                                                form.defaultModel === m
                                                                    ? 'border-amber-500/50 bg-amber-500/10'
                                                                    : 'border-primary/40 bg-primary/5',
                                                            )}
                                                        >
                                                            {m}
                                                            {/* 元数据内联摘要（已配置时直接可见） */}
                                                            {summary && (
                                                                <span className="font-sans text-[10px] text-muted-foreground/70">
                                                                    · {summary}
                                                                </span>
                                                            )}
                                                            {/* 元数据编辑：展开/收起 contextWindow + 定价 */}
                                                            <button
                                                                type="button"
                                                                onClick={() => setMetaExpanded(metaExpanded === m ? null : m)}
                                                                className={cn(
                                                                    'transition-colors',
                                                                    summary
                                                                        ? 'text-primary/70 hover:text-primary'
                                                                        : 'text-muted-foreground/40 hover:text-primary',
                                                                )}
                                                                title={t('modelProviders.metaEdit')}
                                                            >
                                                                <Settings2 className="h-3 w-3"/>
                                                            </button>
                                                            {/* 星标 = 设为默认模型（单选语义，写入 defaultModel 字段） */}
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleDefaultModel(m)}
                                                                className={cn(
                                                                    'transition-colors',
                                                                    form.defaultModel === m
                                                                        ? 'text-amber-500'
                                                                        : 'text-muted-foreground/40 hover:text-amber-500',
                                                                )}
                                                                title={form.defaultModel === m
                                                                    ? t('modelProviders.unsetDefault')
                                                                    : t('modelProviders.setDefault')}
                                                            >
                                                                <Star
                                                                    className={cn('h-3 w-3', form.defaultModel === m && 'fill-current')}/>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => removeModel(m)}
                                                                className="text-muted-foreground hover:text-destructive"
                                                                title={t('modelProviders.removeModel')}
                                                            >
                                                                <X className="h-3 w-3"/>
                                                            </button>
                                                        </span>
                                                    );
                                                })}
                                            </div>
                                            {/* 展开的 chip：元数据编辑器（contextWindow / 定价） */}
                                            {metaExpanded && form.modelMeta[metaExpanded] && (
                                                <ModelMetaEditor
                                                    draft={form.modelMeta[metaExpanded]}
                                                    hasSeed={!!(modelCandidates.find((c) => c.id === metaExpanded)?.contextWindow)}
                                                    onChange={(next) => setField('modelMeta', {
                                                        ...form.modelMeta,
                                                        [metaExpanded]: next,
                                                    })}
                                                />
                                            )}
                                        </div>
                                        {/* 手动添加 */}
                                        <Input
                                            value={modelInput}
                                            onChange={(e) => setModelInput(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                    e.preventDefault();
                                                    addModel({id: modelInput.trim()});
                                                    setModelInput('');
                                                }
                                            }}
                                            placeholder={t('modelProviders.addModelPlaceholder')}
                                            className="font-mono"
                                        />
                                        {/* 默认模型 */}
                                        <div>
                                            <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                                {t('modelProviders.defaultModel')}
                                                <span className="ml-2 font-normal text-muted-foreground/60">
                                                    {t('modelProviders.defaultModelHint')}
                                                </span>
                                            </label>
                                            {modelsList.length > 0 ? (
                                                <select
                                                    value={form.defaultModel}
                                                    onChange={(e) => setField('defaultModel', e.target.value)}
                                                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                                >
                                                    <option value="">{t('modelProviders.defaultModelNone')}</option>
                                                    {modelsList.map((m) => (
                                                        <option key={m} value={m}>{m}</option>
                                                    ))}
                                                </select>
                                            ) : (
                                                <Input
                                                    value={form.defaultModel}
                                                    onChange={(e) => setField('defaultModel', e.target.value)}
                                                    placeholder="deepseek-chat / …"
                                                    className="font-mono"
                                                />
                                            )}
                                        </div>
                                    </FormSection>

                                    {/* ── 分区：高级（折叠，默认收起） ── */}
                                    <details className="rounded-xl glass-card">
                                        <summary
                                            className="flex cursor-pointer select-none items-center gap-2.5 px-4 py-3 text-xs font-medium text-muted-foreground">
                                            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-muted/70">
                                                <SlidersHorizontal className="h-3.5 w-3.5"/>
                                            </span>
                                            {t('modelProviders.sectionAdvanced')}
                                        </summary>
                                        <div className="px-4 pb-4">
                                            <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                                {t('modelProviders.env')}
                                            </label>
                                            <textarea
                                                value={form.env}
                                                onChange={(e) => setField('env', e.target.value)}
                                                placeholder={t('modelProviders.envPlaceholder')}
                                                rows={3}
                                                className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-none"
                                            />
                                        </div>
                                    </details>

                                    {/* ── 底部操作 ── */}
                                    <div className="flex items-center gap-2 border-t border-border/60 pt-4">
                                        <input
                                            type="checkbox"
                                            checked={form.enabled}
                                            onChange={(e) => setField('enabled', e.target.checked)}
                                            className="rounded border-input"
                                            id="provider-enabled-check"
                                        />
                                        <label htmlFor="provider-enabled-check" className="text-sm">
                                            {t('modelProviders.enabled')}
                                        </label>
                                        <div className="ml-auto flex gap-2">
                                            <Button onClick={handleSave} size="sm" disabled={saving}>
                                                {saving
                                                    ? <Loader2 className="h-4 w-4 mr-1 animate-spin"/>
                                                    : <Save className="h-4 w-4 mr-1"/>}
                                                {creating ? t('common.create') : t('common.save')}
                                            </Button>
                                            <Button variant="outline" size="sm" onClick={cancelForm}>
                                                <X className="h-4 w-4 mr-1"/>
                                                {t('common.cancel')}
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </Card>
                    ) : (
                        /* ── 空态 ── */
                        <Card className="h-full flex items-center justify-center">
                            <div className="flex flex-col items-center gap-3">
                                <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-muted/40">
                                    <Cpu className="h-7 w-7 text-muted-foreground/30"/>
                                </span>
                                <p className="text-sm text-muted-foreground">{t('modelProviders.emptyState')}</p>
                                <Button size="sm" onClick={startCreate}>
                                    <Plus className="h-4 w-4 mr-1"/>
                                    {t('modelProviders.add')}
                                </Button>
                            </div>
                        </Card>
                    )}
                </div>
            </div>
        </div>
    );
}
