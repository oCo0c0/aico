/**
 * @file ModelProvidersPage.tsx
 * @description 模型供应商配置管理页面（v3：仿 Orca「供应商 → 模型」概念重构）
 *
 * v3 信息架构（对照 v2 的问题：4 入口各管一段、kind/protocol 技术枚举暴露、
 * 「用 Gemini」双头配置、凭据来源不可见）：
 * - 左侧：**统一供应商卡列表**（buildSupplierCards 组装三类实体：内置引擎 /
 *   pi 供应商 / 自定义端点），每卡带「使用中」徽标或一键切换、凭据来源
 *   （应用配置 / pi CLI 同步 / 引擎凭据）、模型摘要——Orca AccountCard 形态
 * - 右侧：预设画廊（新建第一屏）/ 表单（ProviderForm：概念用户化，kind/protocol
 *   不再暴露为技术选择器）/ 空态引导
 * - 一键切换 = 组合既有 API（select + model-config），后端零改动
 *
 * 保留功能（后端契约不变）：连通性测试、模型拉取、模型元数据编辑（高级折叠）、
 * 默认模型星标、成本概览卡、删除。
 */

import {useState, useEffect, useCallback, useMemo} from 'react';
import {useTranslation} from 'react-i18next';
import {apiGet, apiPost, apiDelete} from '../api';
import {useAppStore} from '../stores/app-store';
import {useSupplierSwitch} from '../hooks/useSupplierSwitch';
import {cn} from '../lib/utils';
import {Button} from '../components/ui/button';
import {Card} from '../components/ui/card';
import {
    Plus,
    RefreshCw,
    Loader2,
    AlertCircle,
    Cpu,
    Coins,
    ChevronDown,
    Zap,
} from 'lucide-react';
import type {
    SafeModelProviderRecord,
    ModelEntry,
    ProviderPreset,
    ModelProvidersListResponse,
    ModelsFetchResponse,
    UpsertResponse,
} from '../types/model-provider-types';
import type {CostAggregation} from '../../types/cost-analytics';
import {SectionHeader} from './settings/SectionHeader';
import {PresetGallery} from './settings/model-providers/PresetGallery';
import {ProviderForm, type ProviderFormData} from './settings/model-providers/ProviderForm';
import {SupplierCardRow} from './settings/model-providers/SupplierCardRow';
import {buildSupplierCards, type SupplierCard} from './settings/model-providers/build-supplier-cards';
import {draftToEntry, entryToDraft, type ModelMetaDraft} from './settings/model-providers/ModelMetaEditor';

/** 新增/编辑表单的初始状态（手动新建 = OpenAI 兼容自定义端点，预设可覆盖） */
function emptyForm(): ProviderFormData {
    return {
        id: '',
        kind: 'custom',
        label: '',
        enabled: true,
        apiKey: '',
        baseUrl: '',
        protocol: 'openai-compat',
        defaultModel: '',
        modelMeta: {} as Record<string, ModelMetaDraft>,
        env: '',
    };
}

/**
 * 模型供应商配置管理页面
 */
export default function ModelProvidersPage() {
    const {t} = useTranslation();
    // pi 引擎的原生检测结果（凭据检测 + 可用模型）：统一卡列表的数据源之一
    const piMeta = useAppStore((s) => s.piMeta);
    // 全局 Provider 目录（切换后即时同步）
    const providerCatalog = useAppStore((s) => s.providerCatalog);
    const refreshProviderCatalog = useAppStore((s) => s.refreshProviderCatalog);
    const fetchAvailableModels = useAppStore((s) => s.fetchAvailableModels);
    // 切换供应商（与 ModelPicker 共享 hook）
    const {switchingKey, switchSupplier: runSwitch, lastError: switchError} = useSupplierSwitch();
    const activeProvider = useAppStore((s) => s.cliProvider.active);
    const modelConfig = useAppStore((s) => s.cliProvider.modelConfig);

    // 列表状态
    const [providers, setProviders] = useState<SafeModelProviderRecord[]>([]);
    const [configFile, setConfigFile] = useState<string>('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    // 卡片测试连接状态
    const [testingKey, setTestingKey] = useState<string | null>(null);

    // 编辑状态
    const [editing, setEditing] = useState<SafeModelProviderRecord | null>(null);
    const [creating, setCreating] = useState(false);
    // 新建流程的预设画廊态：true = 显示预设画廊（第一屏）；选择预设/点「手动配置」后进入表单
    const [galleryMode, setGalleryMode] = useState(true);
    const [saving, setSaving] = useState(false);
    const [form, setForm] = useState<ProviderFormData>(emptyForm());

    // 模型拉取状态（候选只供挑选，不自动写配置；带元数据种子）
    const [fetchingModels, setFetchingModels] = useState(false);
    const [modelCandidates, setModelCandidates] = useState<ModelEntry[]>([]);
    const [metaExpanded, setMetaExpanded] = useState<string | null>(null);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [modelInput, setModelInput] = useState('');

    // 表单连通性测试状态
    const [testingForm, setTestingForm] = useState(false);
    const [testResult, setTestResult] = useState<{ok: boolean; message: string} | null>(null);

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
            // 同步刷新全局 Provider 目录与档位/模型列表：供应商页改动对选择器即时可见
            await refreshProviderCatalog();
            await fetchAvailableModels();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to fetch providers');
        } finally {
            setLoading(false);
        }
    }, [refreshProviderCatalog, fetchAvailableModels]);

    // 首次加载：拉取供应商列表 + 成本概览
    useEffect(() => {
        fetchProviders();
        apiGet<CostAggregation>('/analytics/cost?limit=200')
            .then((d) => setCostData(d))
            .catch(() => setCostData(null));
    }, [fetchProviders]);

    /** 统一供应商卡列表（组装：providers + piMeta + active 状态 + 引擎可用性） */
    const cards = useMemo(() => buildSupplierCards({
        providers,
        piProviders: piMeta?.availableProviders ?? [],
        piModels: piMeta?.availableModels ?? [],
        activeProvider,
        piModelProvider: modelConfig['pi']?.modelProvider,
        engineAvailability: Object.fromEntries(providerCatalog.map((p) => [p.id, p.available])),
    }), [providers, piMeta, activeProvider, modelConfig, providerCatalog]);

    // 卡片分组（使用中 → 已连接 → 未配置）
    const inUseCards = cards.filter((c) => c.active);
    const connectedCards = cards.filter((c) => !c.active && c.connected);
    const unconfiguredCards = cards.filter((c) => !c.active && !c.connected);

    // 一键切换（共享 hook + 页面级反馈：成功 notice / 失败 error banner）
    const switchSupplier = async (card: SupplierCard) => {
        setError(null);
        setNotice(null);
        const ok = await runSwitch(card);
        if (ok) {
            await fetchProviders();
            setNotice(t('modelProviders.switched', {name: card.label}));
        } else {
            setError(switchError ?? t('modelProviders.switchFail'));
        }
    };

    /** 进入新增模式（预设画廊为第一屏） */
    const startCreate = () => {
        setCreating(true);
        setEditing(null);
        setForm(emptyForm());
        setGalleryMode(true);
        setModelCandidates([]);
        setFetchError(null);
        setModelInput('');
        setTestResult(null);
        setMetaExpanded(null);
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
        setModelCandidates([]);
        setFetchError(null);
        setModelInput('');
        setTestResult(null);
    };

    /** 卡片编辑入口：应用记录 → 编辑；pi CLI 合成卡 → 新建预填（只需填 key） */
    const editCard = (card: SupplierCard) => {
        if (card.recordId) {
            const rec = providers.find((p) => p.id === card.recordId);
            if (rec) {
                startEdit(rec);
                return;
            }
        }
        if (card.fromPiCliOnly || card.category === 'pi-provider') {
            // 合成卡（CLI 凭据供应商）：预填 pi 记录，用户补 key 即可
            setCreating(true);
            setEditing(null);
            setForm({
                ...emptyForm(),
                id: `pi:${card.supplierId}`,
                kind: 'pi',
                protocol: 'pi-native',
                label: card.label,
            });
            setGalleryMode(false);
            setModelCandidates([]);
            setFetchError(null);
            setModelInput('');
            setTestResult(null);
            setMetaExpanded(null);
        }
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
    const setField = <K extends keyof ProviderFormData>(
        key: K,
        value: ProviderFormData[K],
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

    /** 用表单当前凭据向端点拉取模型清单；失败就地展示，可手填 */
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

    /** 用表单当前凭据测试连通性：复用 models/fetch 端点，只探测不写配置 */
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

    /** 卡片测试连接（用已保存记录的凭据，不传 key） */
    const testCard = async (card: SupplierCard) => {
        if (!card.recordId) return;
        setTestingKey(card.key);
        setError(null);
        setNotice(null);
        try {
            const rec = providers.find((p) => p.id === card.recordId);
            const resp = await apiPost<ModelsFetchResponse>('/model-providers/models/fetch', {
                baseUrl: rec?.baseUrl || undefined,
                kind: rec?.kind,
                id: card.recordId,
            });
            setNotice(
                t('modelProviders.testOkNamed', {name: card.label, count: resp.models?.length ?? 0}),
            );
        } catch (err) {
            setError(
                t('modelProviders.testFailNamed', {
                    name: card.label,
                    message: err instanceof Error ? err.message : t('modelProviders.testFail'),
                }),
            );
        } finally {
            setTestingKey(null);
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
                // 避免重启时 auto-import 把外部配置覆盖回用户修改前的值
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
    const handleDelete = async (card: SupplierCard) => {
        if (!card.recordId) return;
        if (!confirm(t('modelProviders.deleteConfirm', {name: card.label}))) return;
        try {
            await apiDelete(`/model-providers/${encodeURIComponent(card.recordId)}`);
            if (editing?.id === card.recordId) cancelForm();
            await fetchProviders();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to delete');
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
                        ✕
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
                        ✕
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
                            {t('modelProviders.addProvider')}
                        </Button>
                    </>
                }
            />

            {/* 成本概览卡（API 可达即显示；空数据时展示说明，避免功能不可见） */}
            {costData && (
                <div className="mt-3 rounded-xl border border-border/40 glass-card p-4">
                    {costData.totals.executions === 0 ? (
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

            {/* 主体：左侧统一供应商卡列表 + 右侧内容 */}
            <div className="flex-1 flex gap-4 min-h-0 mt-4">
                {/* 左侧：统一供应商卡列表（Orca AccountsPane 形态） */}
                <div className="w-[340px] flex flex-col flex-shrink-0">
                    <div className="flex items-center justify-between mb-2.5 px-0.5">
                        <span className="text-xs font-medium text-muted-foreground">
                            {t('modelProviders.providers')}
                            <span className="ml-1.5 tabular-nums text-muted-foreground/60">{cards.length}</span>
                        </span>
                        <span className="text-[11px] text-muted-foreground/50" title={configFile}>
                            {configFile ? t('modelProviders.configFileLabel') : ''}
                        </span>
                    </div>
                    <div className="flex-1 overflow-y-auto space-y-3 pr-1">
                        {loading && cards.length === 0 && (
                            <div className="flex items-center justify-center py-8">
                                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground"/>
                            </div>
                        )}

                        {/* 分组：使用中 */}
                        {inUseCards.length > 0 && (
                            <CardGroup title={t('modelProviders.groupInUse')}>
                                {inUseCards.map((card) => (
                                    <SupplierCardRow
                                        key={card.key}
                                        card={card}
                                        onSwitch={switchSupplier}
                                        onEdit={editCard}
                                        onTest={testCard}
                                        onDelete={handleDelete}
                                        switching={switchingKey === card.key}
                                        testing={testingKey === card.key}
                                    />
                                ))}
                            </CardGroup>
                        )}

                        {/* 分组：已连接 */}
                        {connectedCards.length > 0 && (
                            <CardGroup title={t('modelProviders.groupConnected')}>
                                {connectedCards.map((card) => (
                                    <SupplierCardRow
                                        key={card.key}
                                        card={card}
                                        onSwitch={switchSupplier}
                                        onEdit={editCard}
                                        onTest={testCard}
                                        onDelete={handleDelete}
                                        switching={switchingKey === card.key}
                                        testing={testingKey === card.key}
                                    />
                                ))}
                            </CardGroup>
                        )}

                        {/* 分组：未配置 */}
                        {unconfiguredCards.length > 0 && (
                            <CardGroup title={t('modelProviders.groupUnconfigured')}>
                                {unconfiguredCards.map((card) => (
                                    <SupplierCardRow
                                        key={card.key}
                                        card={card}
                                        onSwitch={switchSupplier}
                                        onEdit={editCard}
                                        onTest={testCard}
                                        onDelete={handleDelete}
                                        switching={switchingKey === card.key}
                                        testing={testingKey === card.key}
                                    />
                                ))}
                            </CardGroup>
                        )}
                    </div>
                </div>

                {/* 右侧内容区：预设画廊（新建第一屏）/ 表单 / 空态引导 */}
                <div className="flex-1 min-w-0">
                    {creating && galleryMode ? (
                        /* ── 预设画廊：新建第一屏 ── */
                        <Card className="h-full overflow-y-auto">
                            <div className="p-5">
                                <div className="flex items-center gap-2.5 mb-4">
                                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                                        <Zap className="h-3.5 w-3.5"/>
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <h3 className="text-sm font-semibold">{t('modelProviders.presetGalleryTitle')}</h3>
                                        <p className="text-[11px] text-muted-foreground">
                                            {t('modelProviders.presetGalleryHint')}
                                        </p>
                                    </div>
                                    <Button variant="outline" size="sm" onClick={() => setGalleryMode(false)}>
                                        {t('modelProviders.presetManual')}
                                    </Button>
                                </div>
                                <PresetGallery onPick={applyPreset}/>
                            </div>
                        </Card>
                    ) : (creating || editing) ? (
                        /* ── 表单（v3：概念用户化，kind/protocol 不暴露为技术选择器） ── */
                        <ProviderForm
                            creating={creating}
                            editing={editing}
                            form={form}
                            setField={setField}
                            fetchingModels={fetchingModels}
                            modelCandidates={modelCandidates}
                            fetchModels={fetchModels}
                            fetchError={fetchError}
                            testingForm={testingForm}
                            testResult={testResult}
                            testConnection={testConnection}
                            metaExpanded={metaExpanded}
                            setMetaExpanded={setMetaExpanded}
                            modelInput={modelInput}
                            setModelInput={setModelInput}
                            saving={saving}
                            onSave={handleSave}
                            onCancel={cancelForm}
                            onBackToGallery={creating ? () => setGalleryMode(true) : undefined}
                        />
                    ) : (
                        /* ── 空态引导 ── */
                        <Card className="h-full flex items-center justify-center">
                            <div className="flex flex-col items-center gap-3 max-w-sm text-center">
                                <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-muted/40">
                                    <Zap className="h-7 w-7 text-muted-foreground/30"/>
                                </span>
                                <p className="text-sm text-muted-foreground">{t('modelProviders.emptyHint')}</p>
                                <p className="text-[11px] text-muted-foreground/60">{t('modelProviders.emptyHintSub')}</p>
                                <Button size="sm" onClick={startCreate}>
                                    <Plus className="h-4 w-4 mr-1"/>
                                    {t('modelProviders.addProvider')}
                                </Button>
                            </div>
                        </Card>
                    )}
                </div>
            </div>
        </div>
    );
}

/** 卡片分组容器（小节标题 + 卡列表） */
function CardGroup({title, children}: {title: string; children: React.ReactNode}): React.JSX.Element {
    return (
        <div className="space-y-2">
            <p className="px-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/60">
                {title}
            </p>
            <div className="space-y-2">{children}</div>
        </div>
    );
}
