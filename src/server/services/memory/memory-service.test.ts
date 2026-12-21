/**
 * @file memory-service 提炼闭环单元测试
 * @description 用临时目录隔离四个 store，mock distillRunner/executionReader，
 *              验证：事件订阅覆盖 Agent 链路、四道闸门各自拦截、去重、置信度/过期落盘、
 *              Top-K 召回只注入相关且未过期的笔记。eventBus 为全局单例，每个用例独立 service。
 */

import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {MemoryService, type DistillRunner, type ExecutionRecordReader} from './memory-service.js';
import {MemoryNotesStore} from './memory-notes-store.js';
import {UserProfileStore} from './user-profile-store.js';
import {ProjectFactsStore} from './project-facts-store.js';
import {FeedbackLogStore} from './feedback-log-store.js';
import {eventBus} from '../../event-bus.js';
import {AUTO_NOTES_COOLDOWN_MS} from './memory-distiller.js';

let tmpDir: string;

/** 独立 store（临时目录） */
function makeStores() {
    return {
        userProfileStore: new UserProfileStore(path.join(tmpDir, 'profile.json')),
        projectFactsStore: new ProjectFactsStore(path.join(tmpDir, 'facts.json')),
        feedbackLogStore: new FeedbackLogStore(path.join(tmpDir, 'feedback.json')),
        notesStore: new MemoryNotesStore(path.join(tmpDir, 'notes.json')),
    };
}

/** mock runner：记录调用并返回预设 stdout */
function makeRunner(stdoutByCall: string[]) {
    const calls: Array<{prompt: string; scenario?: string; reasoningEffort?: string}> = [];
    const runner: DistillRunner = {
        runBridge: vi.fn(async (input, options) => {
            calls.push({prompt: input.prompt, scenario: options?.scenario, reasoningEffort: options?.reasoningEffort});
            const stdout = stdoutByCall.shift() ?? '{"memories":[]}';
            return {exitCode: 0, stdout, stderr: ''};
        }),
    };
    return {runner, calls};
}

function makeReader(logs: string[], requirementTitle = '修复登录 bug'): ExecutionRecordReader {
    return {get: async () => ({logs, requirementTitle, status: 'failed'})};
}

/** 等待异步提炼链路（事件 → void promise → runBridge → 落盘）跑完 */
async function flush(): Promise<void> {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
}

describe('MemoryService 提炼闭环', () => {
    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aico-memory-test-'));
    });
    afterEach(() => {
        fs.rmSync(tmpDir, {recursive: true, force: true});
        vi.restoreAllMocks();
    });

    it('未注入 runner 时：事件到达也不报错、不落盘（向后兼容）', async () => {
        const stores = makeStores();
        const svc = new MemoryService(stores);
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x1', status: 'failed', workspacePath: '/ws'}} as never);
        await flush();
        expect(stores.notesStore.list()).toHaveLength(0);
        expect(svc.buildContextEnrichment('/ws', 'query')).toBe('');
    });

    it('Agent 链路失败终态 → 调 light 模型提炼 → 落盘 auto 记忆（含指纹/置信度/过期）', async () => {
        const stores = makeStores();
        const {runner, calls} = makeRunner([
            '{"memories":[{"content":"构建前需先执行 pnpm install，否则 vite 找不到依赖","tags":["build","pnpm"],"confidence":0.9}]}',
        ]);
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['pnpm build 失败: cannot find module'])});
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x2', status: 'failed', workspacePath: '/ws'}} as never);

        await flush();
        expect(calls).toHaveLength(1);
        expect(calls[0].scenario).toBe('light');
        expect(calls[0].reasoningEffort).toBe('low');
        expect(calls[0].prompt).toContain('修复登录 bug');
        const notes = stores.notesStore.list();
        expect(notes).toHaveLength(1);
        expect(notes[0].source).toBe('auto');
        expect(notes[0].workspacePath).toBe('/ws');
        expect(notes[0].confidence).toBe(0.9);
        expect(notes[0].fingerprint).toMatch(/^[0-9a-f]{8}$/);
        expect(Date.parse(notes[0].expiresAt!)).toBeGreaterThan(Date.now());
    });

    it('信号闸门：顺利成功且无工具反复出错 → 不调模型', async () => {
        const stores = makeStores();
        const {runner, calls} = makeRunner([]);
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['read file', 'edit file', 'all tests pass'])});
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x3', status: 'completed', workspacePath: '/ws'}} as never);
        await flush();
        expect(calls).toHaveLength(0);
    });

    it('信号闸门：成功但工具反复出错 ≥3 → 仍提炼（过程有坑）', async () => {
        const stores = makeStores();
        const {runner, calls} = makeRunner(['{"memories":[]}']);
        new MemoryService({
            ...stores,
            distillRunner: runner,
            executionReader: makeReader(['tool failed: exit code 1', 'tool failed: exit code 1', 'Bash error: timeout', 'finally ok']),
        });
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x4', status: 'completed', workspacePath: '/ws'}} as never);
        await flush();
        expect(calls).toHaveLength(1);
    });

    it('aborted / 非 completed|failed 状态 → 忽略', async () => {
        const stores = makeStores();
        const {runner, calls} = makeRunner([]);
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['some log'])});
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x5', status: 'aborted', workspacePath: '/ws'}} as never);
        eventBus.dispatch({type: 'execution:complete', data: {executionId: 'x6', status: 'paused', workspacePath: '/ws'}} as never);
        await flush();
        expect(calls).toHaveLength(0);
    });

    it('传统执行链路 execution:complete 同样触发提炼', async () => {
        const stores = makeStores();
        const {runner, calls} = makeRunner(['{"memories":[]}']);
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['boom'], '传统执行')});
        eventBus.dispatch({type: 'execution:complete', data: {executionId: 'x7', status: 'failed', workspacePath: '/ws'}} as never);
        await flush();
        expect(calls).toHaveLength(1);
    });

    it('去重闸门：同一结论第二次出现 → 不重复入库', async () => {
        const stores = makeStores();
        const content = '{"memories":[{"content":"构建前需先执行 pnpm install，否则 vite 找不到依赖","tags":["build"],"confidence":0.9}]}';
        const {runner, calls} = makeRunner([content, content]);
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['pnpm build 失败'])});
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x8a', status: 'failed', workspacePath: '/ws'}} as never);
        await flush();
        expect(stores.notesStore.list()).toHaveLength(1);

        // 绕过冷却期：把上一条的 createdAt 拨回 5 分钟前
        const first = stores.notesStore.list()[0];
        stores.notesStore.upsert({...first, createdAt: new Date(Date.now() - AUTO_NOTES_COOLDOWN_MS - 1000).toISOString()});
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x8b', status: 'failed', workspacePath: '/ws'}} as never);
        await flush();
        expect(calls).toHaveLength(2); // 模型被调了（去重在模型之后）
        expect(stores.notesStore.list()).toHaveLength(1); // 但没重复入库
    });

    it('限流闸门：冷却期内（上次 auto 落盘 <2min）→ 不调模型', async () => {
        const stores = makeStores();
        stores.notesStore.add('已有的 auto 记忆内容足够长', '/ws', 'auto', [], {fingerprint: 'deadbeef', confidence: 0.9, expiresAt: new Date(Date.now() + 1000).toISOString()});
        const {runner, calls} = makeRunner([]);
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['pnpm build 失败'])});
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x9', status: 'failed', workspacePath: '/ws'}} as never);
        await flush();
        expect(calls).toHaveLength(0);
    });

    it('限流闸门：auto 记忆达到上限 → 不调模型', async () => {
        const stores = makeStores();
        for (let i = 0; i < 50; i++) {
            stores.notesStore.add(`历史 auto 记忆编号 ${i} 内容`, '/ws', 'auto', [], {fingerprint: `fp${i}`});
        }
        const {runner, calls} = makeRunner([]);
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['pnpm build 失败'])});
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x10', status: 'failed', workspacePath: '/ws'}} as never);
        await flush();
        expect(calls).toHaveLength(0);
    });

    it('模型调用失败（exit≠0）→ 只打日志、不落盘、不抛错', async () => {
        const stores = makeStores();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const runner: DistillRunner = {runBridge: vi.fn(async () => ({exitCode: 1, stdout: '', stderr: 'engine down'}))};
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['pnpm build 失败'])});
        eventBus.dispatch({type: 'agent-execution:complete', data: {executionId: 'x11', status: 'failed', workspacePath: '/ws'}} as never);
        await flush();
        expect(stores.notesStore.list()).toHaveLength(0);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('distill failed'));
    });

    it('同一 executionId 并发重复事件 → 只提炼一次', async () => {
        const stores = makeStores();
        const {runner, calls} = makeRunner(['{"memories":[]}']);
        new MemoryService({...stores, distillRunner: runner, executionReader: makeReader(['pnpm build 失败'])});
        const data = {executionId: 'x12', status: 'failed', workspacePath: '/ws'};
        eventBus.dispatch({type: 'agent-execution:complete', data} as never);
        eventBus.dispatch({type: 'execution:complete', data} as never);
        await flush();
        expect(calls).toHaveLength(1);
    });
});

describe('MemoryService Top-K 召回注入', () => {
    let stores: ReturnType<typeof makeStores>;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aico-memory-test-'));
        stores = makeStores();
    });
    afterEach(() => {
        fs.rmSync(tmpDir, {recursive: true, force: true});
    });

    it('只注入与 query 相关的记忆笔记，无关笔记不注入', () => {
        stores.notesStore.add('部署前必须先构建产物否则 nginx 404', '/ws', 'auto', ['deploy']);
        stores.notesStore.add('测试必须用 vitest run', '/ws', 'auto', ['test']);
        const svc = new MemoryService(stores);
        const out = svc.buildContextEnrichment('/ws', '帮我修复部署脚本里的构建问题');
        expect(out).toContain('部署前必须先构建产物');
        expect(out).not.toContain('vitest');
    });

    it('过期 auto 记忆不参与召回', () => {
        stores.notesStore.add('过期的部署记忆需要被忽略掉', '/ws', 'auto', ['deploy'], {expiresAt: new Date(Date.now() - 1000).toISOString()});
        const svc = new MemoryService(stores);
        expect(svc.buildContextEnrichment('/ws', '部署问题')).not.toContain('过期');
    });

    it('manual 来源优先于 auto：同分时 manual 排前', () => {
        stores.notesStore.add('用户手写：部署时记得先构建', '/ws', 'manual', ['deploy']);
        stores.notesStore.add('auto 提炼：部署时记得先构建', '/ws', 'auto', ['deploy'], {confidence: 0.7});
        const svc = new MemoryService(stores);
        const out = svc.buildContextEnrichment('/ws', '部署问题');
        const manualIdx = out.indexOf('用户手写');
        const autoIdx = out.indexOf('auto 提炼');
        expect(manualIdx).toBeGreaterThanOrEqual(0);
        expect(autoIdx).toBeGreaterThan(manualIdx);
    });
});
