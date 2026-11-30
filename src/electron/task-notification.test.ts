/**
 * @module task-notification.test
 * @description 桌面端任务完成通知的纯逻辑单测（投递判定 + 文案组装）
 *
 * 投递策略对齐 Orca：窗口可见且聚焦时不打扰；其余场景（托盘隐藏/最小化/失焦）投递。
 */
import {describe, it, expect} from 'vitest';
import {buildNotification, needsBalloonFallback, shouldDeliver} from './task-notification';

describe('task-notification · shouldDeliver（Orca suppressWhenFocused 语义）', () => {
    it('窗口可见且聚焦 → 不打扰', () => {
        expect(shouldDeliver({isVisible: true, isFocused: true})).toBe(false);
    });

    it('窗口可见但失焦（用户在别的应用）→ 投递', () => {
        expect(shouldDeliver({isVisible: true, isFocused: false})).toBe(true);
    });

    it('窗口隐藏到托盘 / 最小化（不可见）→ 投递', () => {
        expect(shouldDeliver({isVisible: false, isFocused: false})).toBe(true);
        // 不可见却报聚焦（理论不出现，按不可见优先投递）
        expect(shouldDeliver({isVisible: false, isFocused: true})).toBe(true);
    });
});

describe('task-notification · buildNotification', () => {
    it('带任务名：标题固定 Aico，正文为「状态文案：任务名」', () => {
        expect(buildNotification({status: 'completed', taskName: '实现登录页'})).toEqual({
            title: 'Aico',
            body: '任务执行成功：实现登录页',
        });
    });

    it('三种终态文案 + 未知状态回落「任务已结束」', () => {
        expect(buildNotification({status: 'failed'}).body).toBe('任务执行失败');
        expect(buildNotification({status: 'aborted'}).body).toBe('任务已中止');
        expect(buildNotification({status: 'weird'}).body).toBe('任务已结束');
    });
});

describe('task-notification · needsBalloonFallback（dev / portable 的托盘气泡兑底）', () => {
    it('Windows + 未安装运行 → 需要气泡兑底', () => {
        // 当前测试跑在 win32；非 win32 平台此用例按平台常量验证
        const expected = process.platform === 'win32';
        expect(needsBalloonFallback({unpackaged: true})).toBe(expected);
    });

    it('打包安装版 → 不兑底（避免 toast 与气泡双弹）', () => {
        expect(needsBalloonFallback({unpackaged: false})).toBe(false);
    });
});
