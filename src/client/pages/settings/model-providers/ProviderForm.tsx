/**
 * @description 供应商新建/编辑表单（v3 重构：概念用户化）。
 *
 * 相比 v2 的变化（仿 Orca——内部概念不上 UI）：
 * - kind 四选按钮组与 protocol 四选项分段选择器移除：
 *   预设自带类型；手动新建只有「端点协议」二选一（OpenAI 兼容 / Anthropic 兼容）；
 *   编辑时显示只读类型徽标（切换类型 = 删除重建，避免数据迁移语义）
 * - 凭据来源与接入链路在卡面/徽标呈现，表单只管「怎么连上」
 *
 * 保留能力（后端契约不变）：key/baseUrl、测试连接、模型拉取、
 * 模型元数据编辑（高级折叠）、默认模型星标、env 高级、启停。
 */

import {Loader2, Save, X, AlertCircle, Cpu, Globe, Gauge, SlidersHorizontal, KeyRound, PlugZap, Sparkles, Star, Settings2, PenLine} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {cn} from '../../../lib/utils';
import {Button} from '../../../components/ui/button';
import {Input} from '../../../components/ui/input';
import {Card} from '../../../components/ui/card';
import {ModelMetaEditor, entryToDraft, type ModelMetaDraft} from './ModelMetaEditor';
import type {ModelEntry} from '../../../types/model-provider-types';
import type {SafeModelProviderRecord} from '../../../types/model-provider-types';
import type {ModelProviderKind} from '../../../types/model-provider-types';

/** 表单数据（与页面 emptyForm 同构） */
export interface ProviderFormData {
    id: string;
    kind: ModelProviderKind;
    label: string;
    enabled: boolean;
    apiKey: string;
    baseUrl: string;
    protocol: string;
    defaultModel: string;
    modelMeta: Record<string, ModelMetaDraft>;
    env: string;
}

export interface ProviderFormProps {
    creating: boolean;
    editing: SafeModelProviderRecord | null;
    form: ProviderFormData;
    setField: <K extends keyof ProviderFormData>(key: K, value: ProviderFormData[K]) => void;
    /** 模型拉取/连通性测试 */
    fetchingModels: boolean;
    modelCandidates: ModelEntry[];
    fetchModels: () => void;
    fetchError: string | null;
    testingForm: boolean;
    testResult: {ok: boolean; message: string} | null;
    testConnection: () => void;
    /** 元数据编辑器展开态 */
    metaExpanded: string | null;
    setMetaExpanded: (id: string | null) => void;
    modelInput: string;
    setModelInput: (v: string) => void;
    /** 动作 */
    saving: boolean;
    onSave: () => void;
    onCancel: () => void;
    /** 新建流程：返回预设画廊 */
    onBackToGallery?: () => void;
}

/** 类型徽标：用户可读的接入方式描述（只读，切换类型=删除重建） */
function KindBadge({kind, protocol}: {kind: ModelProviderKind; protocol: string}): React.JSX.Element {
    const {t} = useTranslation();
    let label: string;
    if (kind === 'pi') label = t('modelProviders.kindPi');
    else if (kind === 'claude' || kind === 'codex') label = t('modelProviders.kindEngine');
    else if (protocol === 'anthropic') label = t('modelProviders.kindCustomAnthropic');
    else label = t('modelProviders.kindCustomOpenai');
    return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-muted/70 px-2.5 py-1 text-[11px] text-muted-foreground">
            <Cpu className="h-3 w-3"/>
            {label}
        </span>
    );
}

/** 表单分区容器（沿用 v2 视觉） */
function FormSection({
    icon: Icon,
    title,
    hint,
    actions,
    children,
}: {
    icon: typeof Cpu;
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
 * 供应商表单（新建/编辑共用）
 */
export function ProviderForm({
    creating,
    editing,
    form,
    setField,
    fetchingModels,
    modelCandidates,
    fetchModels,
    fetchError,
    testingForm,
    testResult,
    testConnection,
    metaExpanded,
    setMetaExpanded,
    modelInput,
    setModelInput,
    saving,
    onSave,
    onCancel,
    onBackToGallery,
}: ProviderFormProps): React.JSX.Element {
    const {t} = useTranslation();

    // --- 模型列表（chips 编辑 + 元数据） ---
    const modelsList = Object.keys(form.modelMeta);
    const addModel = (entry: ModelEntry) => {
        if (entry.id && !modelsList.includes(entry.id)) {
            setField('modelMeta', {...form.modelMeta, [entry.id]: entryToDraft(entry)});
        }
    };
    const removeModel = (id: string) => {
        if (form.defaultModel === id) setField('defaultModel', '');
        const next = {...form.modelMeta};
        delete next[id];
        setField('modelMeta', next);
        if (metaExpanded === id) setMetaExpanded(null);
    };
    const toggleDefaultModel = (id: string) => {
        setField('defaultModel', form.defaultModel === id ? '' : id);
    };
    /** chip 元数据内联摘要（200k · $3/$15） */
    const metaSummary = (id: string): string | null => {
        const d = form.modelMeta[id];
        if (!d) return null;
        const parts: string[] = [];
        if (d.contextWindow) parts.push(`${(Number(d.contextWindow) / 1000).toFixed(0)}k`);
        if (d.inputPerM && d.outputPerM) parts.push(`$${d.inputPerM}/$${d.outputPerM}`);
        return parts.length > 0 ? parts.join(' · ') : null;
    };

    return (
        <Card className="h-full overflow-y-auto">
            <div className="p-5">
                <div className="flex items-center gap-2.5 mb-5">
                    {creating && onBackToGallery && (
                        <Button variant="ghost" size="icon" className="h-7 w-7"
                                onClick={onBackToGallery}
                                title={t('modelProviders.presetBack')}>
                            <PenLine className="h-4 w-4 rotate-180"/>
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
                        actions={<KindBadge kind={form.kind} protocol={form.protocol}/>}
                    >
                        {/* pi 类型引导（预设带入，用户无需理解 kind） */}
                        {form.kind === 'pi' && (
                            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-600">
                                <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0"/>
                                <p>{t('modelProviders.piCompatHint')}</p>
                            </div>
                        )}
                        {/* 手动新建 custom：端点协议二选一（用户语言，非技术枚举） */}
                        {creating && form.kind === 'custom' && (
                            <div>
                                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                    {t('modelProviders.protocolPickTitle')}
                                </label>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setField('protocol', 'openai-compat')}
                                        className={cn(
                                            'rounded-lg border px-3 py-2.5 text-left transition-colors',
                                            form.protocol === 'openai-compat'
                                                ? 'border-primary bg-primary/10'
                                                : 'border-border text-muted-foreground hover:border-primary/40',
                                        )}
                                    >
                                        <span className="block text-xs font-medium">OpenAI 兼容端点</span>
                                        <span className="block text-[10px] text-muted-foreground/70 mt-0.5">
                                            {t('modelProviders.protocolOpenaiHint')}
                                        </span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setField('protocol', 'anthropic')}
                                        className={cn(
                                            'rounded-lg border px-3 py-2.5 text-left transition-colors',
                                            form.protocol === 'anthropic'
                                                ? 'border-primary bg-primary/10'
                                                : 'border-border text-muted-foreground hover:border-primary/40',
                                        )}
                                    >
                                        <span className="block text-xs font-medium">Anthropic 兼容端点</span>
                                        <span className="block text-[10px] text-muted-foreground/70 mt-0.5">
                                            {t('modelProviders.protocolAnthropicHint')}
                                        </span>
                                    </button>
                                </div>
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
                                    placeholder={form.kind === 'pi' ? 'pi:google' : 'my-provider'}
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
                                    <span className="inline-flex items-center gap-1">
                                        <KeyRound className="h-3 w-3"/>
                                        {t('modelProviders.apiKey')}
                                    </span>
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
                        {/* 已选模型 chips + 元数据编辑 */}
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
                                            {summary && (
                                                <span className="font-sans text-[10px] text-muted-foreground/70">
                                                    · {summary}
                                                </span>
                                            )}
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
                                                <Star className={cn('h-3 w-3', form.defaultModel === m && 'fill-current')}/>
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
                                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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

                    {/* ── 分区：高级（折叠） ── */}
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
                                className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-none"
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
                            <Button onClick={onSave} size="sm" disabled={saving}>
                                {saving
                                    ? <Loader2 className="h-4 w-4 mr-1 animate-spin"/>
                                    : <Save className="h-4 w-4 mr-1"/>}
                                {creating ? t('common.create') : t('common.save')}
                            </Button>
                            <Button variant="outline" size="sm" onClick={onCancel}>
                                <X className="h-4 w-4 mr-1"/>
                                {t('common.cancel')}
                            </Button>
                        </div>
                    </div>
                </div>
            </div>
        </Card>
    );
}
