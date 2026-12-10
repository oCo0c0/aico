/**
 * @description 单个模型的元数据编辑器（contextWindow / 定价）。
 * 全部可选字段：留空 = 不落盘。挂在已选模型 chip 的展开区。
 * draft ↔ ModelEntry 的双向转换函数也由本模块导出（表单统一走 draft 字符串）。
 */

import {useTranslation} from 'react-i18next';
import {Input} from '../../../components/ui/input';
import type {ModelEntry} from '../../../types/model-provider-types';

/** 表单草稿：数值字段用 string 承载（空串 = 未填写） */
export interface ModelMetaDraft {
    id: string;
    contextWindow: string;
    inputPerM: string;
    outputPerM: string;
}

/** ModelEntry → 表单 draft */
export function entryToDraft(entry: ModelEntry): ModelMetaDraft {
    return {
        id: entry.id,
        contextWindow: entry.contextWindow?.toString() ?? '',
        inputPerM: entry.pricing?.inputPerM?.toString() ?? '',
        outputPerM: entry.pricing?.outputPerM?.toString() ?? '',
    };
}

/** draft → ModelEntry（空串字段丢弃；非法数字由服务端 normalizeModelEntry 清洗兜底） */
export function draftToEntry(draft: ModelMetaDraft): ModelEntry {
    const entry: ModelEntry = {id: draft.id};
    const cw = Number(draft.contextWindow);
    if (draft.contextWindow && Number.isFinite(cw)) entry.contextWindow = cw;
    const inM = Number(draft.inputPerM);
    const outM = Number(draft.outputPerM);
    if (draft.inputPerM && draft.outputPerM && Number.isFinite(inM) && Number.isFinite(outM)) {
        entry.pricing = {inputPerM: inM, outputPerM: outM};
    }
    return entry;
}

export function ModelMetaEditor({
    draft,
    onChange,
    hasSeed,
}: {
    draft: ModelMetaDraft;
    onChange: (next: ModelMetaDraft) => void;
    /** 有元数据种子时展示提示（参考值可修改） */
    hasSeed?: boolean;
}) {
    const {t} = useTranslation();
    const set = (patch: Partial<ModelMetaDraft>) => onChange({...draft, ...patch});
    return (
        <div className="mt-1.5 space-y-1.5 rounded-lg border border-border/50 bg-muted/20 p-2">
            {hasSeed && (
                <p className="text-[10px] text-muted-foreground/60">
                    {t('modelProviders.metaSeedHint')}
                </p>
            )}
            <div className="grid grid-cols-3 gap-2">
                <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
                    {t('modelProviders.metaContextWindow')}
                    <Input
                        value={draft.contextWindow}
                        onChange={(e) => set({contextWindow: e.target.value})}
                        placeholder="200000"
                        className="h-7 font-mono text-xs"
                        inputMode="numeric"
                    />
                </label>
                <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
                    {t('modelProviders.metaInputPrice')}
                    <Input
                        value={draft.inputPerM}
                        onChange={(e) => set({inputPerM: e.target.value})}
                        placeholder="3"
                        className="h-7 font-mono text-xs"
                        inputMode="decimal"
                    />
                </label>
                <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
                    {t('modelProviders.metaOutputPrice')}
                    <Input
                        value={draft.outputPerM}
                        onChange={(e) => set({outputPerM: e.target.value})}
                        placeholder="15"
                        className="h-7 font-mono text-xs"
                        inputMode="decimal"
                    />
                </label>
            </div>
            <p className="text-[10px] text-muted-foreground/50">{t('modelProviders.metaPriceUnit')}</p>
        </div>
    );
}
