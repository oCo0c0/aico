/**
 * @description 供应商预设选择器：从预设表新建记录时用。
 * 选择后回调 preset，父组件负责把 kind/label/baseUrl/protocol 预填进表单。
 * 弹层数据来自 GET /api/model-providers/presets（无任何密钥）。
 */

import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {ChevronDown, Sparkles} from 'lucide-react';
import {apiGet} from '../../../api';
import {cn} from '../../../lib/utils';
import type {ProviderPreset, PresetsListResponse} from '../../../types/model-provider-types';

export function PresetPicker({onPick}: {onPick: (preset: ProviderPreset) => void}) {
    const {t} = useTranslation();
    const [presets, setPresets] = useState<ProviderPreset[]>([]);
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);

    // 首次打开时拉取预设表（无密钥，失败静默为空）
    useEffect(() => {
        if (!open || presets.length > 0) return;
        apiGet<PresetsListResponse>('/model-providers/presets')
            .then((d) => setPresets(d.presets ?? []))
            .catch(() => setPresets([]));
    }, [open, presets.length]);

    // 点击外部关闭（镜像 ModelPicker 的 ref + mousedown 模式）
    useEffect(() => {
        if (!open) return;
        const handler = (e: MouseEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [open]);

    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
            >
                <Sparkles className="h-3.5 w-3.5"/>
                {t('modelProviders.presetPicker')}
                <ChevronDown className="h-3 w-3"/>
            </button>
            {open && (
                <div
                    className="absolute right-0 z-50 mt-1 max-h-72 w-80 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg">
                    {presets.length === 0 && (
                        <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('modelProviders.presetEmpty')}</p>
                    )}
                    {presets.map((p) => (
                        <button
                            key={p.id}
                            type="button"
                            onClick={() => {
                                setOpen(false);
                                onPick(p);
                            }}
                            className="flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                        >
                            <span className="flex items-center gap-1.5 text-xs font-medium">
                                {p.label}
                                <span className="rounded-full border border-border/60 px-1.5 text-[10px] font-mono text-muted-foreground">
                                    {p.protocol}
                                </span>
                            </span>
                            <span className="truncate font-mono text-[10px] text-muted-foreground/70">{p.baseUrl}</span>
                            {p.note && <span className="text-[10px] text-muted-foreground/60">{p.note}</span>}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
