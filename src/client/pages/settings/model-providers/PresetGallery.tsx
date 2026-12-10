/**
 * @description 供应商预设画廊 —— 新建供应商的入口体验。
 *
 * 从 GET /api/model-providers/presets 拉取预设表，以两列卡片网格展示：
 * 品牌瓦片（首字母）+ 供应商名 + 协议标签 + Base URL + 说明。
 * 点击卡片回调 onPick（父组件预填表单并进入表单模式）。
 * 与旧的 PresetPicker 下拉相比：预设是「新建流程的第一屏」而非表单角落的小按钮。
 */

import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {Loader2} from 'lucide-react';
import {apiGet} from '../../../api';
import {cn} from '../../../lib/utils';
import type {ProviderPreset, PresetsListResponse} from '../../../types/model-provider-types';

export function PresetGallery({onPick}: {onPick: (preset: ProviderPreset) => void}) {
    const {t} = useTranslation();
    const [presets, setPresets] = useState<ProviderPreset[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let cancelled = false;
        apiGet<PresetsListResponse>('/model-providers/presets')
            .then((d) => {
                if (!cancelled) setPresets(d.presets ?? []);
            })
            .catch(() => {
                if (!cancelled) setPresets([]);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    if (loading) {
        return (
            <div className="flex items-center justify-center py-12">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground"/>
            </div>
        );
    }

    if (presets.length === 0) {
        return (
            <p className="py-8 text-center text-xs text-muted-foreground">
                {t('modelProviders.presetEmpty')}
            </p>
        );
    }

    return (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {presets.map((p) => (
                <button
                    key={p.id}
                    type="button"
                    onClick={() => onPick(p)}
                    className="group flex items-start gap-3 rounded-xl border border-border/50 bg-card/40 p-3.5 text-left transition-all duration-200 hover:border-primary/50 hover:bg-primary/[0.04] hover:shadow-sm"
                >
                    {/* 品牌瓦片：首字母 */}
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/25 to-primary/5 text-sm font-bold text-primary ring-1 ring-inset ring-primary/15">
                        {p.label.charAt(0).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium">{p.label}</span>
                            <span
                                className={cn(
                                    'shrink-0 rounded px-1.5 py-px font-mono text-[9px] leading-4',
                                    p.protocol === 'anthropic'
                                        ? 'bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                        : 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
                                )}
                            >
                                {p.protocol}
                            </span>
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground/80">
                            {p.baseUrl}
                        </span>
                        {p.note && (
                            <span className="mt-1 block text-[11px] leading-snug text-muted-foreground/70">
                                {p.note}
                            </span>
                        )}
                    </span>
                </button>
            ))}
        </div>
    );
}
