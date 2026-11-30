/**
 * @file useTaskNotifications.ts
 * @description 全局任务完成通知（挂 Layout，随应用生命周期常驻）
 *
 * 订阅服务端 WS 终态事件发通知：
 * - Agent 执行：`agent-execution:update`(type=status)，由 useWebSocket 从
 *   `agent-execution:complete` 转发（带 requirementTitle）
 * - 经典执行流程：原始 `ws-message` 的 `execution:complete`（带 planId）
 *
 * 此前通知在各页面的轮询里发：`isPageActive()` 门控 + 隐藏页暂停轮询，
 * 用户切到别的页面、或窗口隐藏到托盘（最需要通知的时刻）时反而不通知。
 * 事件源在服务端，WS 推送不受页面/可见性影响。
 *
 * 同一执行只通知一次（终态事件可能因重连重放）；非终态 status 忽略。
 */
import {useEffect} from 'react';
import {onWsEvent} from '../lib/ws-events';
import {notifyTaskResult} from '../utils/notification';

/** 会发通知的终态集合（与 utils/notification.ts STATUS_TITLE 对齐） */
const TERMINAL_STATUS = new Set(['completed', 'failed', 'aborted']);

export function useTaskNotifications(): void {
    useEffect(() => {
        const notified = new Set<string>();
        const once = (key: string, status: string, taskName?: string) => {
            if (notified.has(key)) return;
            notified.add(key);
            notifyTaskResult(status, taskName);
        };

        const offAgent = onWsEvent('agent-execution:update', (ev) => {
            if (ev.type !== 'status' || !ev.executionId) return;
            if (!TERMINAL_STATUS.has(String(ev.status))) return;
            once(`agent:${ev.executionId}:${ev.status}`, String(ev.status),
                typeof ev.requirementTitle === 'string' ? ev.requirementTitle : undefined);
        });

        const offClassic = onWsEvent('ws-message', (message) => {
            if (message.type !== 'execution:complete') return;
            const data = (message.data ?? {}) as {executionId?: string; status?: string; planId?: string};
            if (!data.executionId || !data.status || !TERMINAL_STATUS.has(data.status)) return;
            once(`exec:${data.executionId}:${data.status}`, data.status,
                data.planId ? `计划 ${data.planId.slice(0, 8)}` : undefined);
        });

        return () => {
            offAgent();
            offClassic();
        };
    }, []);
}
