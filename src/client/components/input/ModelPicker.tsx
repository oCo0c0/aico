/**
 * @file ModelPicker.tsx
 * @description 输入框工具栏的供应商/模型选择器（v3：Orca 式两级切换，弹层向上展开）。
 *
 * v3 变化（消灭「引擎/供应商」两层概念与双头配置）：
 * - 原「引擎区」（providerCatalog 四引擎）+「pi 的 LLM 提供商」双层选择
 *   合并为**统一供应商列表**（buildSupplierCards：内置引擎 / pi 供应商 /
 *   自定义端点三类实体），点选即切换（useSupplierSwitch 组合既有 API）
 * - 供应商按 使用中 → 已连接 → 未配置 分组；未连接禁用
 * - 模型区展示**当前使用中供应商**的模型（pi 用 piMeta、custom 用记录模型、
 *   claude/codex 用档位映射），点选直接下发
 * - 底部「高级配置…」打开 Layout 常驻挂载的 ModelConfigModal（参数与路由专属）
 *
 * 按钮显示「供应商 · 模型」。
 */

import {useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {AnimatePresence, motion} from 'framer-motion';
import {Check, ChevronDown, Cpu, Loader2, Settings2, Star} from 'lucide-react';
import {apiGet} from '../../api';
import {cn} from '../../lib/utils';
import {useAppStore} from '../../stores/app-store';
import {useSupplierSwitch} from '../../hooks/useSupplierSwitch';
import {buildSupplierCards, type SupplierCard} from '../../pages/settings/model-providers/build-supplier-cards';
import type {SafeModelProviderRecord, ModelProvidersListResponse} from '../../types/model-provider-types';

export function ModelPicker() {
    const {t} = useTranslation();
    const active = useAppStore(s => s.cliProvider.active);
    const modelConfig = useAppStore(s => s.cliProvider.modelConfig);
    const providerCatalog = useAppStore(s => s.providerCatalog);
    const availableModels = useAppStore(s => s.availableModels);
    const piMeta = useAppStore(s => s.piMeta);
    const setModelConfig = useAppStore(s => s.setModelConfig);
    const saveModelConfig = useAppStore(s => s.saveModelConfig);
    const fetchAvailableModels = useAppStore(s => s.fetchAvailableModels);
    const setShowModelConfigModal = useAppStore(s => s.setShowModelConfigModal);

    // 统一供应商卡（open 时拉取 providers 后组装）
    const [providers, setProviders] = useState<SafeModelProviderRecord[]>([]);
    const {switchingKey, switchSupplier} = useSupplierSwitch();

    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);

    // 点击外部关闭
    useEffect(() => {
        if (!open) return;
        const handler = (e: MouseEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [open]);

    // 每次打开拉取最新数据：档位/模型列表 + 供应商记录（检测/新增即时可见）
    useEffect(() => {
        if (!open) return;
        void fetchAvailableModels();
        apiGet<ModelProvidersListResponse>('/model-providers')
            .then((d) => setProviders(d.providers ?? []))
            .catch(() => {/* 拉取失败时降级为仅内置引擎卡 */});
    }, [open, fetchAvailableModels]);

    /** 统一供应商卡列表（三分组：使用中 → 已连接 → 未配置） */
    const cards = useMemo(() => buildSupplierCards({
        providers,
        piProviders: piMeta?.availableProviders ?? [],
        piModels: piMeta?.availableModels ?? [],
        activeProvider: active,
        piModelProvider: modelConfig['pi']?.modelProvider,
        engineAvailability: Object.fromEntries(providerCatalog.map((p) => [p.id, p.available])),
    }), [providers, piMeta, active, modelConfig, providerCatalog]);

    /** 当前使用中的供应商卡（模型区数据源） */
    const activeCard = cards.find((c) => c.active);

    // 模型显示名：pi 引擎用 piMeta 匹配 name
    const rawModel = modelConfig[active]?.model ?? '';
    const piModel = active === 'pi'
        ? (piMeta?.availableModels ?? []).find(m => m.id === rawModel)
        : undefined;

    /** 模型选项（按 active 卡的引擎归属） */
    const modelOptions: Array<{value: string; label: string}> = useMemo(() => {
        if (!activeCard) return [];
        if (activeCard.category === 'pi-provider') {
            // pi：piMeta 中该供应商的模型 + 记录模型并集（卡面 models 已合并）
            const fromMeta = (piMeta?.availableModels ?? [])
                .filter(m => m.provider === activeCard.supplierId);
            const seen = new Set<string>();
            const merged = [
                ...fromMeta.map(m => ({value: m.id, label: m.name || m.id})),
                ...activeCard.models.filter(id => !seen.has(id) && !fromMeta.some(m => m.id === id))
                    .map(id => ({value: id, label: id})),
            ];
            // 去重（seen 需要同步 fromMeta）
            fromMeta.forEach(m => seen.add(m.id));
            return merged;
        }
        if (activeCard.category === 'custom-endpoint') {
            return activeCard.models.map(m => ({value: m, label: m}));
        }
        // 内置引擎：档位映射（label 显示「档位 → 实际模型」）
        const tiers = availableModels[active]?.tiers;
        return (tiers ?? []).map(item => ({
            value: item.value,
            label: item.value === item.model ? item.model : `${item.label} → ${item.model}`,
        }));
    }, [activeCard, active, piMeta, availableModels]);

    // 默认模型置顶（稳定排序）
    const defaultModel = activeCard?.defaultModel;
    const orderedModels: Array<{value: string; label: string}> = defaultModel
        ? [...modelOptions].sort(
            (a, b) => Number(b.value === defaultModel) - Number(a.value === defaultModel),
        )
        : modelOptions;

    /** 切换供应商（hook：组合 select + model-config） */
    const handleSwitch = async (card: SupplierCard) => {
        if (card.active || switchingKey) return;
        const ok = await switchSupplier(card);
        if (!ok) console.error('ModelPicker: switch supplier failed');
    };

    /** 选择模型：乐观写 store，再持久化到后端 */
    const selectModel = async (model: string) => {
        setModelConfig(active, {model});
        try {
            await saveModelConfig(active, {...modelConfig[active], model});
        } catch (err) {
            console.error('ModelPicker: save model failed', err);
        }
        setOpen(false);
    };

    /** 按钮文案：供应商 · 模型 */
    const buttonLabel = activeCard
        ? `${activeCard.label} · ${piModel?.name ?? (rawModel || '—')}`
        : `${active} · ${rawModel || '—'}`;

    return (
        <div className="relative" ref={rootRef}>
            <button
                type="button"
                onClick={() => setOpen(!open)}
                disabled={!!switchingKey}
                title={buttonLabel}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-popover/60 px-2 text-[11px]
                    font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors max-w-52
                    disabled:opacity-50"
            >
                <Cpu className="h-3.5 w-3.5 shrink-0"/>
                <span className="truncate">{buttonLabel}</span>
                {switchingKey
                    ? <Loader2 className="h-3 w-3 shrink-0 animate-spin"/>
                    : <ChevronDown className="h-3 w-3 shrink-0"/>}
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
                        {/* ── 供应商区（统一列表：使用中 → 已连接 → 未配置） ── */}
                        <p className="px-2 pt-1 pb-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                            {t('common.chatInput.provider')}
                        </p>
                        <div className="max-h-[240px] overflow-y-auto scrollbar-sleek">
                            {cards.map(card => (
                                <button
                                    key={card.key}
                                    type="button"
                                    onClick={() => void handleSwitch(card)}
                                    disabled={!!switchingKey || (!card.connected && !card.active)}
                                    className={cn(
                                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors',
                                        card.active
                                            ? 'bg-accent text-foreground font-medium'
                                            : card.connected
                                            ? 'text-muted-foreground hover:bg-accent hover:text-foreground'
                                            : 'text-muted-foreground/40 cursor-not-allowed',
                                    )}
                                    title={card.connected
                                        ? card.key
                                        : t('modelProviders.switchDisabledUnconnected')}
                                >
                                    {card.active
                                        ? <Check className="h-3.5 w-3.5 shrink-0 text-primary"/>
                                        : <span className="w-3.5 shrink-0"/>}
                                    <span className="truncate flex-1 text-left">{card.label}</span>
                                    {/* 引擎徽标（接入链路，用户可读） */}
                                    <span className="shrink-0 rounded bg-muted/70 px-1 font-mono text-[9px] text-muted-foreground/80">
                                        {card.engineBadge}
                                    </span>
                                    {switchingKey === card.key && (
                                        <Loader2 className="h-3 w-3 shrink-0 animate-spin"/>
                                    )}
                                    {!card.connected && !card.active && (
                                        <span className="shrink-0 text-[9px] text-amber-500/70">未连接</span>
                                    )}
                                </button>
                            ))}
                        </div>

                        {/* ── 模型区（当前供应商的模型） ── */}
                        {orderedModels.length > 0 && (
                            <>
                                <div className="my-1 h-px bg-border/60"/>
                                <p className="px-2 pt-0.5 pb-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                                    {t('common.chatInput.model')}
                                </p>
                                <div className="max-h-56 overflow-y-auto scrollbar-sleek">
                                    {orderedModels.map(m => (
                                        <button
                                            key={m.value}
                                            type="button"
                                            onClick={() => void selectModel(m.value)}
                                            className={cn(
                                                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors',
                                                m.value === rawModel
                                                    ? 'bg-accent text-foreground font-medium'
                                                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                                            )}
                                        >
                                            {m.value === rawModel
                                                ? <Check className="h-3.5 w-3.5"/>
                                                : <span className="w-3.5"/>}
                                            <span className="truncate">{m.label}</span>
                                            {/* 默认模型标注：星标（该模型已置顶） */}
                                            {m.value === defaultModel && (
                                                <Star className="ml-auto h-2.5 w-2.5 shrink-0 fill-amber-400 text-amber-400"/>
                                            )}
                                        </button>
                                    ))}
                                </div>
                            </>
                        )}

                        {/* ── 底部：高级配置（参数与路由） ── */}
                        <div className="my-1 h-px bg-border/60"/>
                        <button
                            type="button"
                            onClick={() => {
                                setOpen(false);
                                setShowModelConfigModal(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                        >
                            <Settings2 className="h-3.5 w-3.5"/>
                            {t('common.chatInput.openModelConfig')}
                        </button>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
