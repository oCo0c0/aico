/**
 * @description 供应商一键切换（Orca Switch 语义）——模型供应商页与 ModelPicker 共享。
 *
 * 切换 = 组合既有 API，后端零改动：
 * - pi 供应商：select('pi')（若未激活）→ model-config(pi) 设 modelProvider + 模型
 * - 内置引擎 / 自定义端点：select(供应商 id)
 * 切换后同步全局目录、档位/模型列表与 store 的 active。
 *
 * UI 反馈（成功提示/错误横幅）由调用方按场景决定（页面 banner / Picker 静默），
 * 本 hook 只返回成功与否。
 */

import {useCallback, useState} from 'react';
import {apiPost} from '../api';
import {useAppStore} from '../stores/app-store';
import type {SupplierCard} from '../pages/settings/model-providers/build-supplier-cards';

export interface UseSupplierSwitchResult {
    /** 进行中的切换（卡片 key；null = 空闲） */
    switchingKey: string | null;
    /** 执行切换；返回是否成功（失败时错误已在调用方场景外抛出，可自行捕获） */
    switchSupplier: (card: SupplierCard) => Promise<boolean>;
    /** 最后一次切换的错误信息（调用方决定展示方式） */
    lastError: string | null;
}

export function useSupplierSwitch(): UseSupplierSwitchResult {
    const activeProvider = useAppStore((s) => s.cliProvider.active);
    const modelConfig = useAppStore((s) => s.cliProvider.modelConfig);
    const saveModelConfig = useAppStore((s) => s.saveModelConfig);
    const setCliProvider = useAppStore((s) => s.setCliProvider);
    const refreshProviderCatalog = useAppStore((s) => s.refreshProviderCatalog);
    const fetchAvailableModels = useAppStore((s) => s.fetchAvailableModels);

    const [switchingKey, setSwitchingKey] = useState<string | null>(null);
    const [lastError, setLastError] = useState<string | null>(null);

    const switchSupplier = useCallback(async (card: SupplierCard): Promise<boolean> => {
        setSwitchingKey(card.key);
        setLastError(null);
        try {
            if (card.category === 'pi-provider') {
                // pi 供应商：先切到 pi 引擎（若未激活），再设底层供应商 + 模型
                if (activeProvider !== 'pi') {
                    await apiPost('/system/cli-provider/select', {providerId: 'pi'});
                    setCliProvider(true, 'pi');
                }
                const piConfig = modelConfig['pi'] ?? {};
                const model = card.defaultModel || card.models[0];
                await saveModelConfig('pi', {
                    ...piConfig,
                    modelProvider: card.supplierId,
                    ...(model ? {model} : {}),
                });
            } else {
                // 内置引擎 / 自定义端点：select 即可
                await apiPost('/system/cli-provider/select', {providerId: card.supplierId});
                setCliProvider(true, card.supplierId);
            }
            await refreshProviderCatalog();
            await fetchAvailableModels();
            return true;
        } catch (err) {
            setLastError(err instanceof Error ? err.message : String(err));
            return false;
        } finally {
            setSwitchingKey(null);
        }
    }, [activeProvider, modelConfig, saveModelConfig, setCliProvider, refreshProviderCatalog, fetchAvailableModels]);

    return {switchingKey, switchSupplier, lastError};
}
