/**
 * @file tabs-appearance.tsx
 * @description 快捷设置面板 · 外观/字体/吉祥物 三个页签（app-store 偏好）
 *
 * 外观页签对齐 dsh-wallpaper-engine 的「外观」分区：配色（6 预设 + 自定义取色）、
 * 玻璃颜色（6 预设 + 自定义 + 跟随主题）、主题、玻璃透明度、语言。
 * 背景图/视频统一走「壁纸」页签（wallpaper-store，服务端持久化），
 * 旧的「背景照片（经典）」dataURL 方案已随 body.has-bg 一并移除。
 */
import {useMemo} from 'react';
import {useTranslation} from 'react-i18next';
import {cn} from '../../lib/utils';
import {
    ACCENT_PRESETS,
    CODE_THEME_PRESETS,
    GLASS_COLOR_PRESETS,
    lightenHex,
} from '../../lib/appearance';
import {
    CUSTOM_FONT_VALUE,
    DEFAULT_FONT_EN,
    DEFAULT_FONT_SIZE,
    DEFAULT_FONT_ZH,
    EN_FONT_OPTIONS,
    ZH_FONT_OPTIONS,
    familyOfSystemValue,
    firstQuotedFamily,
    isFontInstalled,
    stackForFamily,
    systemFontValue,
} from '../../lib/font-options';
import {useSystemFonts} from '../../hooks/use-system-fonts';
import {PET_FORMS, PetAvatar} from '../mascot/pets';
import {useAppStore} from '../../stores/app-store';
import {Input} from '../ui/input';
import {Row, SectionTitle, SegmentedControl, SliderRow, Toggle} from './controls';

/** 下拉控件样式（沿用项目既有表单写法） */
const SELECT_CLASS = 'flex h-8 w-full rounded-md border border-input bg-transparent px-2 py-1 text-xs shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/** 色板按钮（选中态描边 + 对勾位置感） */
function Swatch({hex, active, title, onClick}: {
    hex: string;
    active: boolean;
    title: string;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            title={title}
            onClick={onClick}
            className={cn(
                'h-7 w-7 rounded-full border border-border/60 shadow-sm transition-transform hover:scale-110',
                active && 'ring-2 ring-ring ring-offset-2 ring-offset-background'
            )}
            style={{background: hex}}
        />
    );
}

/** 外观页签：配色 / 玻璃颜色 / 主题 / 透明度 / 语言 */
export function AppearanceTab() {
    const {t, i18n} = useTranslation();
    const theme = useAppStore(s => s.ui.theme);
    const setTheme = useAppStore(s => s.setTheme);
    const locale = useAppStore(s => s.ui.locale);
    const setLocale = useAppStore(s => s.setLocale);
    const accent = useAppStore(s => s.ui.accent);
    const setAccent = useAppStore(s => s.setAccent);
    const glassColor = useAppStore(s => s.ui.glassColor);
    const setGlassColor = useAppStore(s => s.setGlassColor);
    const codeTheme = useAppStore(s => s.ui.codeTheme);
    const setCodeTheme = useAppStore(s => s.setCodeTheme);
    const opacity = useAppStore(s => s.ui.opacity);
    const setOpacity = useAppStore(s => s.setOpacity);

    const activeAccentId = accent
        ? ACCENT_PRESETS.find(p => p.from.toLowerCase() === accent.from.toLowerCase())?.id ?? 'custom'
        : 'classic';

    const handleLocaleChange = (next: 'zh' | 'en') => {
        if (next === locale) return;
        setLocale(next);
        i18n.changeLanguage(next);
    };

    return (
        <div className="space-y-5">
            <section>
                <SectionTitle title={t('settings.qs.accent')} desc={t('settings.qs.accentDesc')}/>
                <div className="flex items-center gap-2">
                    {ACCENT_PRESETS.map(p => (
                        <Swatch
                            key={p.id}
                            hex={p.from}
                            active={activeAccentId === p.id}
                            title={t(`settings.qs.accent_${p.id}`)}
                            onClick={() => setAccent({from: p.from, to: p.to})}
                        />
                    ))}
                    <label
                        className={cn(
                            'relative h-7 w-7 cursor-pointer overflow-hidden rounded-full border border-border/60 shadow-sm transition-transform hover:scale-110',
                            activeAccentId === 'custom' && 'ring-2 ring-ring ring-offset-2 ring-offset-background'
                        )}
                        title={t('settings.qs.accentCustom')}
                        style={activeAccentId === 'custom' && accent ? {background: accent.from} : {
                            background: 'conic-gradient(#ef4444,#eab308,#22c55e,#3b82f6,#8b5cf6,#ec4899,#ef4444)'
                        }}
                    >
                        <input
                            type="color"
                            className="absolute inset-0 cursor-pointer opacity-0"
                            onChange={(e) => {
                                const from = e.target.value;
                                setAccent({from, to: lightenHex(from, 12)});
                            }}
                        />
                    </label>
                    {accent && (
                        <button
                            type="button"
                            className="ml-auto rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                            onClick={() => setAccent(null)}
                        >
                            {t('settings.qs.resetAccent')}
                        </button>
                    )}
                </div>
            </section>

            <section>
                <SectionTitle title={t('settings.qs.glassColor')} desc={t('settings.qs.glassColorDesc')}/>
                <div className="flex items-center gap-2">
                    {GLASS_COLOR_PRESETS.map(p => (
                        <Swatch
                            key={p.id}
                            hex={p.hex}
                            active={glassColor?.toLowerCase() === p.hex.toLowerCase()}
                            title={t(`settings.qs.glass_${p.id}`)}
                            onClick={() => setGlassColor(p.hex)}
                        />
                    ))}
                    <label
                        className={cn(
                            'relative h-7 w-7 cursor-pointer overflow-hidden rounded-full border border-border/60 shadow-sm transition-transform hover:scale-110',
                            glassColor && !GLASS_COLOR_PRESETS.some(p => p.hex.toLowerCase() === glassColor.toLowerCase())
                            && 'ring-2 ring-ring ring-offset-2 ring-offset-background'
                        )}
                        title={t('settings.qs.glassCustom')}
                        style={glassColor ? {background: glassColor} : {
                            background: 'conic-gradient(#ffffff,#9ca3af,#374151,#ffffff)'
                        }}
                    >
                        <input
                            type="color"
                            className="absolute inset-0 cursor-pointer opacity-0"
                            onChange={(e) => setGlassColor(e.target.value)}
                        />
                    </label>
                    {glassColor && (
                        <button
                            type="button"
                            className="ml-auto rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                            onClick={() => setGlassColor(null)}
                        >
                            {t('settings.qs.followTheme')}
                        </button>
                    )}
                </div>
            </section>

            <section>
                <SectionTitle title={t('settings.qs.codeTheme')} desc={t('settings.qs.codeThemeDesc')}/>
                <div className="flex flex-wrap items-center gap-2">
                    {CODE_THEME_PRESETS.map(p => {
                        const active = codeTheme === p.id;
                        // auto（跟随主题）用主题 token 呈现，其余用预设自身的底色/前景色
                        return (
                            <button
                                key={p.id}
                                type="button"
                                title={t(`settings.qs.code_${p.id}`)}
                                onClick={() => setCodeTheme(p.id)}
                                className={cn(
                                    'flex h-9 w-16 items-center justify-center rounded-md border border-border/60 text-[11px] font-mono shadow-sm transition-transform hover:scale-105',
                                    !p.bg && 'bg-muted/60 text-muted-foreground',
                                    active && 'ring-2 ring-ring ring-offset-2 ring-offset-background',
                                )}
                                style={p.bg ? {background: p.bg, color: p.fg} : undefined}
                            >
                                {'</>'}
                            </button>
                        );
                    })}
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                    {t(`settings.qs.code_${codeTheme}`)}
                </p>
            </section>

            <section>
                <SectionTitle title={t('settings.appearance.theme')}/>
                <SegmentedControl
                    value={theme}
                    options={[
                        {value: 'light', label: t('settings.appearance.themeLight')},
                        {value: 'dark', label: t('settings.appearance.themeDark')},
                    ]}
                    onChange={setTheme}
                />
            </section>

            <section>
                <SectionTitle title={t('settings.appearance.opacity')} desc={t('settings.appearance.opacityHint')}/>
                <SliderRow
                    label={t('settings.appearance.opacityGlobal')}
                    min={0.3} max={1} step={0.05} value={opacity.global}
                    onChange={(v) => setOpacity({global: v})}
                    format={(v) => `${Math.round(v * 100)}%`}
                />
                <SliderRow
                    label={t('settings.appearance.opacitySidebar')}
                    min={0.3} max={1} step={0.05} value={opacity.sidebar}
                    onChange={(v) => setOpacity({sidebar: v})}
                    format={(v) => `${Math.round(v * 100)}%`}
                />
                <SliderRow
                    label={t('settings.appearance.opacityInput')}
                    min={0.3} max={1} step={0.05} value={opacity.input}
                    onChange={(v) => setOpacity({input: v})}
                    format={(v) => `${Math.round(v * 100)}%`}
                />
            </section>

            <section>
                <SectionTitle title={t('settings.appearance.language')}/>
                <SegmentedControl
                    value={locale}
                    options={[
                        {value: 'zh', label: t('settings.appearance.langZh')},
                        {value: 'en', label: t('settings.appearance.langEn')},
                    ]}
                    onChange={handleLocaleChange}
                />
            </section>
        </div>
    );
}

/**
 * 字体下拉（推荐 + 系统字体 + 自定义三段）。
 * option value 约定：内置选项 = 完整字体栈；系统字体 = 'sys:' 前缀 + 族名；
 * 自定义 = 哨兵（选中仅切换输入框语义，不改栈）。
 * 系统字体项以自身字体渲染（所见即所得）；内置项沿用 canvas 安装检测（未安装禁用）。
 */
function FontSelect({t, value, onChange, builtinOptions, builtinInstalled, builtinDefaultKey, systemFonts, onPointerDown}: {
    t: (key: string) => string;
    value: string;
    onChange: (stack: string) => void;
    builtinOptions: ReadonlyArray<{labelKey: string; value: string}>;
    builtinInstalled: boolean[];
    /** 该内置项永不因未安装被禁用（"系统默认"类兜底项） */
    builtinDefaultKey: string;
    systemFonts: string[];
    onPointerDown?: React.PointerEventHandler<HTMLSelectElement>;
}) {
    const builtinMatch = builtinOptions.find(o => o.value === value);
    /** 回显：内置未命中时，栈首族名若在系统组中 → 选中对应系统项，否则显示"自定义" */
    const family = firstQuotedFamily(value);
    const sysMatch = !builtinMatch && family !== null && systemFonts.includes(family)
        ? systemFontValue(family)
        : null;
    const selectValue = builtinMatch ? builtinMatch.value : (sysMatch ?? CUSTOM_FONT_VALUE);

    return (
        <select
            value={selectValue}
            onPointerDown={onPointerDown}
            onChange={(e) => {
                const v = e.target.value;
                if (v === CUSTOM_FONT_VALUE) return;
                const f = familyOfSystemValue(v);
                onChange(f !== null ? stackForFamily(f) : v);
            }}
            className={SELECT_CLASS}
        >
            <optgroup label={t('settings.appearance.fontGroupRecommended')}>
                {builtinOptions.map((opt, i) => (
                    <option
                        key={opt.value}
                        value={opt.value}
                        disabled={!builtinInstalled[i] && opt.labelKey !== builtinDefaultKey}
                    >
                        {t(opt.labelKey)}{!builtinInstalled[i] ? t('settings.appearance.fontNotInstalled') : ''}
                    </option>
                ))}
            </optgroup>
            {systemFonts.length > 0 && (
                <optgroup label={t('settings.appearance.fontGroupSystem')}>
                    {systemFonts.map(f => (
                        <option key={f} value={systemFontValue(f)} style={{fontFamily: stackForFamily(f)}}>
                            {f}
                        </option>
                    ))}
                </optgroup>
            )}
            <option value={CUSTOM_FONT_VALUE}>{t('settings.appearance.fontCustom')}</option>
        </select>
    );
}

/** 字体页签：字体族/字号 + 字体颜色/字重/光标（对齐 dsh-wallpaper-engine「字体」页签） */
export function FontTab() {
    const {t} = useTranslation();
    const fontFamilyZh = useAppStore(s => s.ui.fontFamilyZh);
    const fontFamilyEn = useAppStore(s => s.ui.fontFamilyEn);
    const fontSize = useAppStore(s => s.ui.fontSize);
    const setFontFamily = useAppStore(s => s.setFontFamily);
    const setFontSize = useAppStore(s => s.setFontSize);
    const fontColor = useAppStore(s => s.ui.fontColor);
    const setFontColor = useAppStore(s => s.setFontColor);
    /** 本机系统字体（桌面版；Web 模式为空数组 → 下拉仅内置 + 自定义）。
     *  refresh：枚举受 transient activation 约束时，在下拉 pointerdown 手势里重试 */
    const {fonts: systemFonts, refresh: refreshSystemFonts} = useSystemFonts();

    // 内置组已展示的字体族（首个带引号族名）在系统组中剔除，避免两组重复
    const zhBuiltinFamilies = useMemo(() => new Set(ZH_FONT_OPTIONS.map(o => firstQuotedFamily(o.value))), []);
    const enBuiltinFamilies = useMemo(() => new Set(EN_FONT_OPTIONS.map(o => firstQuotedFamily(o.value))), []);
    const zhSystemFonts = useMemo(() => systemFonts.filter(f => !zhBuiltinFamilies.has(f)), [systemFonts, zhBuiltinFamilies]);
    const enSystemFonts = useMemo(() => systemFonts.filter(f => !enBuiltinFamilies.has(f)), [systemFonts, enBuiltinFamilies]);

    /** 各内置字体栈的本机可用性（挂载时检测一次） */
    const zhInstalled = useMemo(() => ZH_FONT_OPTIONS.map(o => isFontInstalled(firstQuotedFamily(o.value) ?? '')), []);
    const enInstalled = useMemo(() => EN_FONT_OPTIONS.map(o => isFontInstalled(firstQuotedFamily(o.value) ?? '')), []);

    return (
        <div className="space-y-4">
            <section>
                <SectionTitle title={t('settings.appearance.fontZh')}/>
                <FontSelect
                    t={t}
                    value={fontFamilyZh}
                    builtinOptions={ZH_FONT_OPTIONS}
                    builtinInstalled={zhInstalled}
                    builtinDefaultKey="settings.appearance.fontSystemDefault"
                    systemFonts={zhSystemFonts}
                    onPointerDown={refreshSystemFonts}
                    onChange={(stack) => setFontFamily(stack, fontFamilyEn)}
                />
                {/* 自定义字体栈输入：始终显示（内置选中时为空占位，直接输入即切换自定义） */}
                <Input
                    className="mt-2"
                    value={ZH_FONT_OPTIONS.some(o => o.value === fontFamilyZh) ? '' : fontFamilyZh}
                    placeholder={t('settings.appearance.fontCustomPlaceholder')}
                    onChange={(e) => {
                        if (e.target.value.trim()) setFontFamily(e.target.value, fontFamilyEn);
                    }}
                />
            </section>

            <section>
                <SectionTitle title={t('settings.appearance.fontEn')}/>
                <FontSelect
                    t={t}
                    value={fontFamilyEn}
                    builtinOptions={EN_FONT_OPTIONS}
                    builtinInstalled={enInstalled}
                    builtinDefaultKey="settings.appearance.fontSystemUi"
                    systemFonts={enSystemFonts}
                    onPointerDown={refreshSystemFonts}
                    onChange={(stack) => setFontFamily(fontFamilyZh, stack)}
                />
                <Input
                    className="mt-2"
                    value={EN_FONT_OPTIONS.some(o => o.value === fontFamilyEn) ? '' : fontFamilyEn}
                    placeholder={t('settings.appearance.fontCustomPlaceholder')}
                    onChange={(e) => {
                        if (e.target.value.trim()) setFontFamily(fontFamilyZh, e.target.value);
                    }}
                />
            </section>

            <SliderRow
                label={t('settings.appearance.fontSize')}
                min={12} max={18} step={1} value={fontSize}
                onChange={setFontSize}
                format={(v) => `${v}px`}
            />

            {/* 字体颜色 / 字重（总开关，关闭 = 一键恢复主题文字外观） */}
            <section className="rounded-xl border border-border/40 p-3">
                <Row label={t('settings.qs.fontCustom')} hint={t('settings.qs.fontCustomHint')}>
                    <Toggle
                        checked={fontColor.enabled}
                        onChange={(v) => setFontColor({enabled: v})}
                        label={t('settings.qs.fontCustom')}
                    />
                </Row>
                {fontColor.enabled && (
                    <>
                        <Row label={t('settings.qs.fontColor')} hint={t('settings.qs.fontColorHint')}>
                            <label
                                className="relative h-7 w-7 cursor-pointer overflow-hidden rounded-full border border-border/60 shadow-sm"
                                title={t('settings.qs.fontColor')}
                                style={{background: fontColor.color}}
                            >
                                <input
                                    type="color"
                                    className="absolute inset-0 cursor-pointer opacity-0"
                                    value={fontColor.color}
                                    onChange={(e) => setFontColor({color: e.target.value})}
                                />
                            </label>
                        </Row>
                        <SliderRow
                            label={t('settings.qs.fontWeight')}
                            min={100} max={900} step={50} value={fontColor.weight}
                            onChange={(v) => setFontColor({weight: v})}
                            format={(v) => String(v)}
                        />
                        {/* 实时预览（内联着色）：取色器选中即所见 */}
                        <p
                            className="mt-1 rounded-lg bg-secondary/50 px-3 py-2 text-sm"
                            style={{color: fontColor.color, fontWeight: fontColor.weight}}
                        >
                            {t('settings.appearance.fontPreview')}
                        </p>
                    </>
                )}
            </section>

            {/* 输入光标颜色：独立于总开关（与壁纸/玻璃颜色相近看不清时单独调） */}
            <section className="rounded-xl border border-border/40 p-3">
                <Row label={t('settings.qs.caretColor')} hint={t('settings.qs.caretColorHint')}>
                    <div className="flex items-center gap-2">
                        {fontColor.caretColor && (
                            <button
                                type="button"
                                className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                                onClick={() => setFontColor({caretColor: null})}
                            >
                                {t('settings.qs.caretAuto')}
                            </button>
                        )}
                        <label
                            className={cn(
                                'relative block h-7 w-7 cursor-pointer overflow-hidden rounded-full border border-border/60 shadow-sm',
                                !fontColor.caretColor && 'opacity-50'
                            )}
                            title={t('settings.qs.caretColor')}
                            style={{background: fontColor.caretColor ?? 'conic-gradient(#ffffff,#111111,#ffffff)'}}
                        >
                            <input
                                type="color"
                                className="absolute inset-0 cursor-pointer opacity-0"
                                value={fontColor.caretColor ?? '#ffffff'}
                                onChange={(e) => setFontColor({caretColor: e.target.value})}
                            />
                        </label>
                    </div>
                </Row>
            </section>

            <button
                type="button"
                className="w-full rounded-lg border border-border/60 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => {
                    setFontFamily(DEFAULT_FONT_ZH, DEFAULT_FONT_EN);
                    setFontSize(DEFAULT_FONT_SIZE);
                }}
            >
                {t('settings.qs.resetFont')}
            </button>
        </div>
    );
}

/** 吉祥物页签：形态卡片 / 显示开关 / 大小 / 状态气泡（桌面端 = 独立悬浮窗，Web = 应用内右下角） */
export function MascotTab() {
    const {t} = useTranslation();
    const mascot = useAppStore(s => s.ui.mascot);
    const setMascot = useAppStore(s => s.setMascot);

    return (
        <div className="space-y-4">
            <section>
                <SectionTitle title={t('settings.mascot.form')} desc={t('settings.mascot.formDesc')}/>
                <div className="grid grid-cols-3 gap-2">
                    {PET_FORMS.map(form => (
                        <button
                            key={form.id}
                            type="button"
                            className={cn(
                                'flex flex-col items-center gap-1 rounded-xl border bg-secondary/30 px-2 py-3 transition-all',
                                mascot.form === form.id
                                    ? 'border-primary ring-2 ring-primary/30'
                                    : 'border-border/50 hover:border-primary/40'
                            )}
                            onClick={() => setMascot({form: form.id})}
                        >
                            <PetAvatar form={form.id} mood="idle" width={78}/>
                            <span className={cn(
                                'text-xs font-medium',
                                mascot.form === form.id ? 'text-primary' : 'text-muted-foreground'
                            )}>
                                {t(form.labelKey)}
                            </span>
                        </button>
                    ))}
                </div>
            </section>
            <div className="divide-y divide-border/40">
                <Row label={t('settings.mascot.show')} hint={t('settings.mascot.showHint')}>
                    <Toggle
                        checked={mascot.enabled}
                        onChange={(v) => setMascot({enabled: v})}
                        label={t('settings.mascot.show')}
                    />
                </Row>
                <Row label={t('settings.mascot.bubble')} hint={t('settings.mascot.bubbleHint')}>
                    <Toggle
                        checked={mascot.bubble}
                        onChange={(v) => setMascot({bubble: v})}
                        label={t('settings.mascot.bubble')}
                    />
                </Row>
                <Row label={t('settings.mascot.position')} hint={t('settings.mascot.positionHint')}>
                    <button
                        type="button"
                        disabled={!mascot.position}
                        onClick={() => setMascot({position: null})}
                        className="rounded-md border border-border/60 px-2.5 py-1 text-xs text-muted-foreground transition-colors
                            hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                    >
                        {t('settings.mascot.resetPosition')}
                    </button>
                </Row>
            </div>
            <SliderRow
                label={t('settings.mascot.size')}
                min={0.5} max={2.5} step={0.1} value={mascot.size}
                onChange={(v) => setMascot({size: v})}
                format={(v) => `${v.toFixed(1)}x`}
            />
            <p className="rounded-lg bg-secondary/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                {t('settings.mascot.desktopHint')}
            </p>
        </div>
    );
}
