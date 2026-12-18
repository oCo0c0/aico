/**
 * @file ModelConfigModal.tsx
 * @description 模型配置弹窗组件（v3 瘦身重做）
 *
 * v3 职责收敛（消灭双头配置）：
 * - **引擎/供应商/模型的选择**全部收归输入框旁的 ModelPicker（供应商→模型两级）
 *   与模型供应商页——本弹窗不再提供「pi 的 LLM 提供商」「模型」选择
 * - 本弹窗只管**引擎级参数**：推理强度、扩展思考、流式输出
 * - 场景路由（主力/轻量）保留
 * - 顶部提供当前供应商/模型的只读摘要（一眼看清在配什么，去哪切换）
 *
 * 面板按当前激活引擎的能力声明（capabilities）渲染配置字段（数据驱动不变）。
 */

import {useState, useEffect} from 'react';
import {useAppStore} from '../stores/app-store';
import {X, Bot, Terminal, Sparkles, Loader2, Route, Cpu} from 'lucide-react';
import {Button} from './ui/button';
import {supplierLabelOf} from '../pages/settings/model-providers/build-supplier-cards';

/** 推理强度选项 */
const REASONING_EFFORTS = [
    {value: 'low', label: 'Low'},
    {value: 'medium', label: 'Medium'},
    {value: 'high', label: 'High'},
    {value: 'xhigh', label: 'XHigh'},
    {value: 'max', label: 'Max'},
] as const;

interface ModelConfigModalProps {
    open: boolean;
    onClose: () => void;
}

/** 模型设置（与后端 ProviderModelSettings 镜像的宽松形态） */
type ModelSettings = {
    model?: string;
    streaming?: boolean;
    reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    extendedThinking?: boolean;
    maxTokens?: number;
    modelProvider?: string;
};

/**
 * 模型配置弹窗（v3：参数与路由专属）
 */
export function ModelConfigModal({open, onClose}: ModelConfigModalProps) {
    const activeProvider = useAppStore((s) => s.cliProvider.active);
    const modelConfig = useAppStore((s) => s.cliProvider.modelConfig);
    const routing = useAppStore((s) => s.cliProvider.routing);
    const providerCatalog = useAppStore((s) => s.providerCatalog);
    const fetchModelConfig = useAppStore((s) => s.fetchModelConfig);
    const saveModelConfig = useAppStore((s) => s.saveModelConfig);
    const saveModelRouting = useAppStore((s) => s.saveModelRouting);
    const setModelConfig = useAppStore((s) => s.setModelConfig);

    const [saving, setSaving] = useState(false);
    // 场景路由草稿（打开时从 store 同步；保存时提交）
    const [routingDraft, setRoutingDraft] = useState<{main?: string; light?: string}>({});

    // 弹窗打开时加载最新配置；同步路由草稿
    useEffect(() => {
        if (!open) return;
        void fetchModelConfig();
    }, [open, fetchModelConfig]);
    useEffect(() => {
        setRoutingDraft(routing);
    }, [routing]);

    if (!open) return null;

    // Provider 目录条目（能力声明 + 显示名），未加载时降级
    const entry = providerCatalog.find(p => p.id === activeProvider);
    const label = entry?.label ?? activeProvider;
    const caps = entry?.capabilities;
    const config: ModelSettings = modelConfig[activeProvider] ?? {};

    // 当前供应商/模型摘要（只读——选择收归 ModelPicker 与模型供应商页）
    const currentSummary = (() => {
        if (activeProvider === 'pi') {
            const piConfig = modelConfig['pi'] ?? {};
            const supplier = piConfig.modelProvider
                ? supplierLabelOf(piConfig.modelProvider)
                : '未选择';
            const model = piConfig.model ?? '—';
            return `${supplier}（经 Pi）· ${model}`;
        }
        const model = modelConfig[activeProvider]?.model ?? '—';
        return `${label} · ${model}`;
    })();

    /** 保存当前引擎参数与场景路由 */
    const handleSave = async () => {
        setSaving(true);
        try {
            await saveModelConfig(activeProvider, config);
            // 路由有变更时一并提交（未变更跳过，避免无谓的缓存失效）
            if (JSON.stringify(routingDraft) !== JSON.stringify(routing)) {
                await saveModelRouting(routingDraft);
            }
            onClose();
        } catch {
            // 错误已在 store 中记录
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
            <div className="glass-panel rounded-xl shadow-2xl w-full max-w-lg mx-4">
                {/* 头部 */}
                <div className="flex items-center justify-between px-6 py-4 border-b border-border">
                    <div className="flex items-center gap-2">
                        {activeProvider === 'codex'
                            ? <Terminal className="h-5 w-5 text-primary"/>
                            : activeProvider === 'pi'
                            ? <Sparkles className="h-5 w-5 text-primary"/>
                            : <Bot className="h-5 w-5 text-primary"/>
                        }
                        <h2 className="text-lg font-semibold text-foreground">
                            引擎参数 — {label}
                        </h2>
                    </div>
                    <Button variant="ghost" size="icon" onClick={onClose} className="h-8 w-8">
                        <X className="h-4 w-4"/>
                    </Button>
                </div>

                {/* 内容 */}
                <div className="px-6 py-4 space-y-4">
                    {/* 当前供应商/模型摘要（只读；选择收归输入框旁的模型选择器） */}
                    <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/30 rounded-md px-3 py-2">
                        <Cpu className="h-3.5 w-3.5 shrink-0"/>
                        <span className="shrink-0">当前：</span>
                        <span className="truncate font-medium text-foreground/80">{currentSummary}</span>
                        <span className="ml-auto shrink-0">供应商/模型在输入框旁的选择器切换</span>
                    </div>

                    {/* 推理强度：按能力声明渲染 */}
                    {caps?.supportsReasoningEffort && (
                        <div>
                            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                                推理强度（Reasoning Effort）
                            </label>
                            <div className="flex gap-1.5 flex-wrap">
                                {REASONING_EFFORTS.map(effort => (
                                    <button
                                        key={effort.value}
                                        onClick={() => setModelConfig(activeProvider, {reasoningEffort: effort.value})}
                                        className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                                            config.reasoningEffort === effort.value
                                                ? 'bg-primary text-primary-foreground'
                                                : 'bg-muted text-muted-foreground hover:bg-muted/70'
                                        }`}
                                    >
                                        {effort.label}
                                    </button>
                                ))}
                            </div>
                            <p className="text-xs text-muted-foreground/70 mt-1.5">
                                Max 为最强推理，Low 为最快速响应
                            </p>
                        </div>
                    )}

                    {/* 开关组 */}
                    <div className="space-y-2">
                        {caps?.supportsExtendedThinking && (
                            <ToggleRow
                                label="扩展思考（Extended Thinking）"
                                description="启用后模型会进行更深入的思考"
                                checked={config.extendedThinking ?? false}
                                onChange={(v) => setModelConfig(activeProvider, {extendedThinking: v})}
                            />
                        )}
                        <ToggleRow
                            label="流式输出（Streaming）"
                            description="启用后实时输出响应内容"
                            checked={config.streaming ?? true}
                            onChange={(v) => setModelConfig(activeProvider, {streaming: v})}
                        />
                    </div>

                    {/* ── 场景路由：轻量调用可指向更便宜的 Provider ── */}
                    <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/20 p-3">
                        <div>
                            <div className="flex items-center gap-1.5 text-sm font-medium">
                                <Route className="h-3.5 w-3.5 text-primary"/>
                                场景路由
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5">
                                主力场景（计划/执行/agent）与轻量场景（Prompt 优化、需求摘要）可各用一个 Provider
                            </p>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                                主力场景
                                <select
                                    value={routingDraft.main ?? ''}
                                    onChange={(e) => setRoutingDraft((prev) => ({...prev, main: e.target.value || undefined}))}
                                    className="flex h-8 w-full rounded-md border border-input bg-transparent px-2.5 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                >
                                    <option value="">跟随当前引擎</option>
                                    {providerCatalog.map((p) => (
                                        <option key={p.id} value={p.id}>{p.label}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                                轻量场景
                                <select
                                    value={routingDraft.light ?? ''}
                                    onChange={(e) => setRoutingDraft((prev) => ({...prev, light: e.target.value || undefined}))}
                                    className="flex h-8 w-full rounded-md border border-input bg-transparent px-2.5 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                >
                                    <option value="">跟随主力</option>
                                    {providerCatalog.map((p) => (
                                        <option key={p.id} value={p.id}>{p.label}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <p className="text-[11px] text-muted-foreground/70">轻量调用：Prompt 优化、需求拉取摘要。指向便宜模型可显著降成本</p>
                    </div>
                </div>

                {/* 底部按钮 */}
                <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-border">
                    <Button variant="outline" onClick={onClose} disabled={saving}>
                        取消
                    </Button>
                    <Button onClick={handleSave} disabled={saving}>
                        {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin"/>}
                        保存配置
                    </Button>
                </div>
            </div>
        </div>
    );
}

/** 开关行组件 */
function ToggleRow({
    label,
    description,
    checked,
    onChange,
}: {
    label: string;
    description?: string;
    checked: boolean;
    onChange: (v: boolean) => void;
}) {
    return (
        <div className="flex items-center justify-between rounded-md border border-border px-3 py-2.5">
            <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-foreground">{label}</div>
                {description && (
                    <div className="text-xs text-muted-foreground/70 mt-0.5">{description}</div>
                )}
            </div>
            <button
                onClick={() => onChange(!checked)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    checked ? 'bg-primary' : 'bg-muted'
                }`}
            >
                <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-background shadow transition-transform ${
                        checked ? 'translate-x-4' : 'translate-x-1'
                    }`}
                />
            </button>
        </div>
    );
}
