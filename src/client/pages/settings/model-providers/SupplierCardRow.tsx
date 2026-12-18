/**
 * @description 统一供应商卡（仿 Orca AccountCard）。
 *
 * 单张卡呈现一个「供应商 + 接入方式」组合：
 * - 品牌瓦片 + 名称 + 引擎徽标（「经 Pi」/「Claude 引擎」…）
 * - 连接状态：凭据来源（应用配置 / pi CLI 同步 / 引擎凭据）+ key 掩码
 * - 模型摘要：默认模型星标 + 模型数
 * - 「使用中」徽标（active 高亮）或「切换」按钮（一键切换，Orca Switch 语义）
 * - hover 操作：测试连接 / 编辑 / 删除（按卡类别可用性显隐）
 */

import {KeyRound, Loader2, PlugZap, Trash2, PenLine, Star, Zap, Sparkles} from 'lucide-react';
import {cn} from '../../../lib/utils';
import {Button} from '../../../components/ui/button';
import {useTranslation} from 'react-i18next';
import type {SupplierCard} from './build-supplier-cards';

/** 凭据来源 → 徽标文案（i18n 键） */
const CREDENTIAL_LABEL_KEYS: Record<string, string> = {
    app: 'modelProviders.credentialApp',
    'pi-cli': 'modelProviders.credentialPiCli',
    engine: 'modelProviders.credentialEngine',
};

export interface SupplierCardRowProps {
    card: SupplierCard;
    /** 一键切换（使用中的卡不再显示切换按钮） */
    onSwitch: (card: SupplierCard) => void;
    /** 编辑应用记录（builtin/pi 记录/custom；合成卡 undefined → 显示「配置」入口） */
    onEdit: (card: SupplierCard) => void;
    /** 测试连接（仅应用记录卡） */
    onTest: (card: SupplierCard) => void;
    /** 删除应用记录（引擎卡不可删） */
    onDelete: (card: SupplierCard) => void;
    switching: boolean;
    testing: boolean;
}

export function SupplierCardRow({
    card,
    onSwitch,
    onEdit,
    onTest,
    onDelete,
    switching,
    testing,
}: SupplierCardRowProps): React.JSX.Element {
    const {t} = useTranslation();

    const credentialLabel = card.credentialSource
        ? t(CREDENTIAL_LABEL_KEYS[card.credentialSource])
        : t('modelProviders.credentialNone');

    return (
        <div
            className={cn(
                'group rounded-xl border p-3.5 transition-all duration-200 hover:border-primary/40 hover:shadow-sm',
                card.active
                    ? 'border-primary/60 bg-primary/[0.04] ring-1 ring-primary/20'
                    : 'border-border/60 glass-card',
                !card.connected && 'opacity-80',
            )}
        >
            {/* 标题行：品牌瓦片 + 名称 + 徽标 + 使用中/切换 */}
            <div className="flex items-center gap-3">
                <span
                    className={cn(
                        'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold ring-1 ring-inset',
                        card.active
                            ? 'bg-gradient-to-br from-primary/30 to-primary/10 text-primary ring-primary/20'
                            : 'bg-gradient-to-br from-primary/20 to-primary/5 text-primary/80 ring-primary/10',
                    )}
                >
                    {card.label.charAt(0).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                        <span className="text-sm font-medium truncate">{card.label}</span>
                        {/* 引擎徽标：接入链路（用户可读，非技术枚举） */}
                        <span className="shrink-0 rounded-full bg-muted/70 px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                            {card.engineBadge}
                        </span>
                        {/* 连接状态点 */}
                        <span
                            className={cn(
                                'h-2 w-2 shrink-0 rounded-full',
                                card.connected ? 'bg-emerald-500' : 'bg-muted-foreground/30',
                            )}
                            title={card.connected ? t('modelProviders.connected') : t('modelProviders.credentialNone')}
                        />
                    </div>
                    {/* 凭据来源行（透明化：应用配置 / pi CLI 同步 / 引擎凭据） */}
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
                        <KeyRound className="h-3 w-3 shrink-0"/>
                        <span className={cn(card.credentialSource === 'pi-cli' && 'text-sky-600 dark:text-sky-400')}>
                            {credentialLabel}
                        </span>
                        {card.keyMasked && (
                            <span className="font-mono truncate">{card.keyMasked}</span>
                        )}
                    </div>
                </div>
                {/* 右侧：使用中徽标 or 切换按钮（Orca Switch 语义） */}
                {card.active ? (
                    <span className="flex shrink-0 items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary">
                        <Zap className="h-3 w-3 fill-current"/>
                        {t('modelProviders.inUse')}
                    </span>
                ) : (
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-7 shrink-0"
                        disabled={switching || !card.connected}
                        title={card.connected ? t('modelProviders.switchToHint') : t('modelProviders.switchDisabledUnconnected')}
                        onClick={() => onSwitch(card)}
                    >
                        {switching
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin"/>
                            : <Zap className="h-3.5 w-3.5"/>}
                        {t('modelProviders.switchTo')}
                    </Button>
                )}
            </div>

            {/* 模型摘要行：默认模型 + 模型数 */}
            {(card.models.length > 0 || card.defaultModel) && (
                <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
                    {card.defaultModel && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-px font-mono text-[10px] text-amber-600 dark:text-amber-400">
                            <Star className="h-2.5 w-2.5 fill-current"/>
                            {card.defaultModel}
                        </span>
                    )}
                    {card.models.length > 0 && (
                        <span className="truncate">
                            {t('modelProviders.modelCount', {count: card.models.length})}
                        </span>
                    )}
                </div>
            )}

            {/* 自定义端点 baseUrl */}
            {card.baseUrl && (
                <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground/60">
                    {card.baseUrl}
                </p>
            )}

            {/* pi CLI 合成卡提示：应用内无记录，凭据来自 CLI 登录 */}
            {card.fromPiCliOnly && (
                <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-600 dark:text-sky-400">
                    <Sparkles className="h-3 w-3 shrink-0"/>
                    <span className="min-w-0 flex-1">
                        {t('modelProviders.piCliOnlyHint')}
                    </span>
                </div>
            )}

            {/* hover 操作行（按卡类别可用性显隐） */}
            <div className="mt-2.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                {card.recordId && (
                    <>
                        <Button
                            variant="ghost" size="icon" className="h-7 w-7"
                            title={t('modelProviders.testConnection')}
                            disabled={testing}
                            onClick={() => onTest(card)}
                        >
                            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin"/> : <PlugZap className="h-3.5 w-3.5"/>}
                        </Button>
                        <Button
                            variant="ghost" size="icon" className="h-7 w-7"
                            title={t('common.edit')}
                            onClick={() => onEdit(card)}
                        >
                            <PenLine className="h-3.5 w-3.5"/>
                        </Button>
                    </>
                )}
                {/* 合成卡（无记录）：引导转为应用记录 */}
                {card.fromPiCliOnly && (
                    <Button
                        variant="ghost" size="sm" className="h-7"
                        title={t('modelProviders.configureKeyHint')}
                        onClick={() => onEdit(card)}
                    >
                        <PenLine className="h-3.5 w-3.5 mr-1"/>
                        {t('modelProviders.configureKey')}
                    </Button>
                )}
                {card.category !== 'builtin-engine' && card.recordId && (
                    <Button
                        variant="ghost" size="icon"
                        className="h-7 w-7 text-destructive hover:text-destructive"
                        title={t('common.delete')}
                        onClick={() => onDelete(card)}
                    >
                        <Trash2 className="h-3.5 w-3.5"/>
                    </Button>
                )}
            </div>
        </div>
    );
}
