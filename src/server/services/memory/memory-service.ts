/**
 * @module memory-service
 * @description 记忆系统门面服务
 *
 * 协调用户画像、项目特征、反馈日志、记忆笔记四个 store，
 * 提供：自动收集项目特征、构建 prompt 增强上下文（含按任务相关度 Top-K 召回）、
 * 执行终态后异步提炼情景记忆（signal → distill → dedupe → throttle 四道闸门）。
 * 通过 eventBus 订阅 execution:complete / agent-execution:complete / test:complete 事件，自动更新记忆。
 */
import fs from 'fs';
import path from 'path';
import {eventBus} from '../../event-bus.js';
import {UserProfileStore, type UserProfile} from './user-profile-store.js';
import {ProjectFactsStore, type ProjectFact} from './project-facts-store.js';
import {FeedbackLogStore, type FeedbackEntry} from './feedback-log-store.js';
import {MemoryNotesStore} from './memory-notes-store.js';
import {
    buildDistillPrompt,
    countToolErrors,
    dedupeMemories,
    isAutoNotesAllowed,
    memoryFingerprint,
    parseDistilledMemories,
    shouldDistill,
    trimLogsForDistill,
} from './memory-distiller.js';
import {getErrorMessage} from '../../utils/error-utils.js';

/** auto 记忆的默认有效期（30 天；到期不再参与召回，由 maxRecords 自然淘汰） */
const AUTO_MEMORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 提炼所需的轻量模型调用端口（CLIRunnerService 结构兼容，便于测试注入）
 * ——走场景路由的 light Provider（routing.light，缺省同主力），控制成本。
 */
export interface DistillRunner {
    runBridge(input: {prompt: string; cwd?: string; maxTurns?: number}, options?: {
        workspacePath: string;
        scenario?: 'main' | 'light';
        reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
        signal?: AbortSignal;
    }): Promise<{exitCode: number | null; stdout: string; stderr?: string}>;
}

/** 提炼所需的最小执行记录读取端口（AgentExecutionStore 结构兼容） */
export interface ExecutionRecordReader {
    get(executionId: string): Promise<{
        requirementTitle?: string;
        logs?: string[];
        status?: string;
    } | null | undefined>;
}

/** MemoryService 的可选依赖（缺省全部走默认实例；index.ts 注入提炼所需的 runner/reader） */
export interface MemoryServiceOptions {
    userProfileStore?: UserProfileStore;
    projectFactsStore?: ProjectFactsStore;
    feedbackLogStore?: FeedbackLogStore;
    notesStore?: MemoryNotesStore;
    /** 轻量模型调用（注入后启用执行后自动提炼；缺省关闭） */
    distillRunner?: DistillRunner;
    /** 执行记录读取（提炼素材来源） */
    executionReader?: ExecutionRecordReader;
}

/**
 * execution:complete / agent-execution:complete 事件的数据结构
 * （前者为传统执行链路，后者为 Agent 自主执行链路；两者 payload 形状一致）
 */
interface ExecutionCompleteData {
    executionId?: string;
    status?: string;
    workspacePath?: string;
    requirementTitle?: string;
}

/**
 * test:complete 事件的数据结构
 */
interface TestCompleteData {
    taskId?: string;
    status?: string;
    results?: {
        totalTests?: number;
        passed?: number;
        failed?: number;
        framework?: string;
    };
}

/**
 * 记忆系统门面服务
 */
export class MemoryService {
    private userProfileStore: UserProfileStore;
    private projectFactsStore: ProjectFactsStore;
    private feedbackLogStore: FeedbackLogStore;
    private notesStore: MemoryNotesStore;
    private distillRunner?: DistillRunner;
    private executionReader?: ExecutionRecordReader;
    /** 正在提炼中的 executionId（防止同一执行重复触发） */
    private distilling = new Set<string>();

    /**
     * @param optionsOrProfile - MemoryServiceOptions 对象（推荐）；或沿用旧的位置参数首参 UserProfileStore
     * @deprecated 位置参数形式保留向后兼容（现有调用点均为无参构造）
     */
    constructor(
        optionsOrProfile?: MemoryServiceOptions | UserProfileStore,
        projectFactsStore?: ProjectFactsStore,
        feedbackLogStore?: FeedbackLogStore,
        notesStore?: MemoryNotesStore,
    ) {
        // 判别：UserProfileStore 是具体类（非 JsonStore 子类），instanceof 可靠；
        // 其余情况视为 options 对象（undefined 也走这条路）
        const isLegacy = optionsOrProfile instanceof UserProfileStore;
        const opts: MemoryServiceOptions = isLegacy
            ? {userProfileStore: optionsOrProfile, projectFactsStore, feedbackLogStore, notesStore}
            : (optionsOrProfile ?? {});
        this.userProfileStore = opts.userProfileStore ?? new UserProfileStore();
        this.projectFactsStore = opts.projectFactsStore ?? new ProjectFactsStore();
        this.feedbackLogStore = opts.feedbackLogStore ?? new FeedbackLogStore();
        this.notesStore = opts.notesStore ?? new MemoryNotesStore();
        this.distillRunner = opts.distillRunner;
        this.executionReader = opts.executionReader;

        this.registerListeners();
    }

    /**
     * 注册事件订阅
     */
    private registerListeners(): void {
        eventBus.onEvent('execution:complete', (data: unknown) => this.handleExecutionComplete(data));
        // Agent 自主执行链路的终态事件（素材最丰富：logs + steps）
        eventBus.onEvent('agent-execution:complete', (data: unknown) => this.handleExecutionComplete(data));
        eventBus.onEvent('test:complete', (data: unknown) => this.handleTestComplete(data));
    }

    /**
     * 处理执行完成事件：异步提炼情景记忆（四道闸门，任一不过则不落盘）。
     * 不拋错、不阻塞事件链：提炼失败只打日志。
     */
    private handleExecutionComplete(data: unknown): void {
        try {
            const payload = data as ExecutionCompleteData;
            const executionId = payload.executionId;
            const status = payload.status;
            if (!executionId || (status !== 'completed' && status !== 'failed')) return;
            // 中止不是终态教训来源（用户主动停，无结论可学）；paused 不是终态
            if (!this.distillRunner || !this.executionReader) return;
            if (this.distilling.has(executionId)) return;
            this.distilling.add(executionId);

            void this.distillFromExecution({...payload, executionId, status}).finally(() => this.distilling.delete(executionId));
        } catch (err) {
            console.error(`[memory] handleExecutionComplete error: ${getErrorMessage(err)}`);
        }
    }

    /**
     * 从一次执行记录提炼情景记忆并落盘。
     * 顺序：限流预检（省钱：不满足就不调模型）→ 读素材 → 信号闸门 → 调模型 →
     * 解析 → 去重 → 落盘（再校验一次限流，防并发下超限）。
     */
    private async distillFromExecution(payload: ExecutionCompleteData & {executionId: string; status: 'completed' | 'failed'}): Promise<void> {
        const runner = this.distillRunner!;
        const reader = this.executionReader!;
        const workspacePath = payload.workspacePath ?? '';

        // 限流预检：冷却期/超限时不花模型调用
        const now = Date.now();
        if (!isAutoNotesAllowed(
            this.notesStore.countFor(workspacePath || undefined, 'auto'),
            this.notesStore.latestCreatedAt(workspacePath || undefined, 'auto'),
            now,
        )) {
            return;
        }

        const execution = await reader.get(payload.executionId);
        const logs = execution?.logs ?? [];
        const input = {
            executionId: payload.executionId,
            status: payload.status,
            taskTitle: payload.requirementTitle ?? execution?.requirementTitle ?? '',
            logs: trimLogsForDistill(logs),
            toolErrorCount: countToolErrors(logs),
        };
        // 信号闸门：没东西可学就不调模型
        if (!shouldDistill(input)) return;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 90_000);
        // 提炼是纯文本生成（无工具），拿 stdout；exit≠0 / 异常都只打日志不落盘
        let raw: string;
        try {
            const result = await runner.runBridge(
                {prompt: buildDistillPrompt(input), cwd: workspacePath || process.cwd()},
                {
                    workspacePath: workspacePath || process.cwd(),
                    scenario: 'light',
                    reasoningEffort: 'low',
                    signal: controller.signal,
                },
            );
            if (result.exitCode !== 0) {
                console.warn(`[memory] distill failed (exit ${result.exitCode}): ${(result.stderr || '').slice(0, 200)}`);
                return;
            }
            raw = result.stdout;
        } catch (err) {
            console.warn(`[memory] distill error: ${getErrorMessage(err)}`);
            return;
        } finally {
            clearTimeout(timer);
        }

        const candidates = parseDistilledMemories(raw);
        if (candidates.length === 0) return;

        const {kept, deduped} = dedupeMemories(
            candidates,
            this.notesStore.fingerprintsFor(workspacePath || undefined, 'auto'),
        );
        if (deduped > 0) {
            console.log(`[memory] distill: skipped ${deduped} duplicate(s) for ${payload.executionId}`);
        }
        if (kept.length === 0) return;

        // 落盘前再校验一次限流（并发执行可能在上面的 await 期间写入了 auto 记忆）
        if (!isAutoNotesAllowed(
            this.notesStore.countFor(workspacePath || undefined, 'auto'),
            this.notesStore.latestCreatedAt(workspacePath || undefined, 'auto'),
            Date.now(),
        )) {
            return;
        }

        const expiresAt = new Date(Date.now() + AUTO_MEMORY_TTL_MS).toISOString();
        for (const m of kept) {
            this.notesStore.add(
                m.content,
                workspacePath,
                'auto',
                m.tags,
                {fingerprint: memoryFingerprint(m.content), confidence: m.confidence, expiresAt},
            );
        }
        console.log(`[memory] distilled ${kept.length} memor${kept.length === 1 ? 'y' : 'ies'} from ${payload.executionId}`);
    }

    /**
     * 处理测试完成事件 — 更新测试框架偏好
     */
    private handleTestComplete(data: unknown): void {
        try {
            const payload = data as TestCompleteData;
            if (!payload?.results?.framework) return;

            // 记录成功的测试框架偏好
            const profile = this.userProfileStore.get();
            if (payload.results.framework && payload.status === 'completed') {
                const current = profile.frameworkPreferences?.test;
                if (current !== payload.results.framework) {
                    this.userProfileStore.update({
                        frameworkPreferences: {
                            ...profile.frameworkPreferences,
                            test: payload.results.framework,
                        },
                    });
                }
            }
        } catch (err) {
            console.error(`[memory] handleTestComplete error: ${getErrorMessage(err)}`);
        }
    }

    /**
     * 自动收集项目特征
     *
     * 读取 package.json、tsconfig.json 等配置文件，推断技术栈、测试框架、目录约定。
     * 首次遇到新 workspace 时调用。
     */
    collectProjectFacts(workspacePath: string): ProjectFact | null {
        try {
            const resolved = path.resolve(workspacePath);
            if (!fs.existsSync(resolved)) return null;

            const techStack: string[] = [];
            const testFrameworks: string[] = [];
            let sourceDir = 'src';
            let testDir = 'tests';
            let buildTool = 'npm';
            const configFiles: string[] = [];

            // 读取 package.json
            const pkgPath = path.join(resolved, 'package.json');
            if (fs.existsSync(pkgPath)) {
                try {
                    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
                    const deps = {...pkg.dependencies, ...pkg.devDependencies};

                    // 技术栈推断
                    if (deps.typescript) techStack.push('typescript');
                    if (deps.react) techStack.push('react');
                    if (deps.vue) techStack.push('vue');
                    if (deps.express) techStack.push('express');
                    if (deps.next) techStack.push('nextjs');
                    if (deps.vite) { techStack.push('vite'); buildTool = 'vite'; }

                    // 测试框架推断
                    if (deps.vitest) testFrameworks.push('vitest');
                    if (deps.jest) testFrameworks.push('jest');
                    if (deps.playwright) testFrameworks.push('playwright');
                    if (deps['@playwright/test']) testFrameworks.push('playwright');
                    if (deps.mocha) testFrameworks.push('mocha');

                    // 目录约定推断
                    if (deps.typescript && fs.existsSync(path.join(resolved, 'tsconfig.json'))) {
                        configFiles.push('tsconfig.json');
                    }
                } catch {
                    // package.json 解析失败，跳过
                }
            }

            // 检测源码目录
            for (const dir of ['src', 'lib', 'app', 'source']) {
                if (fs.existsSync(path.join(resolved, dir))) {
                    sourceDir = dir;
                    break;
                }
            }

            // 检测测试目录
            for (const dir of ['tests', 'test', '__tests__', 'spec', 'e2e']) {
                if (fs.existsSync(path.join(resolved, dir))) {
                    testDir = dir;
                    break;
                }
            }

            // 检测 Python 项目
            if (fs.existsSync(path.join(resolved, 'requirements.txt')) ||
                fs.existsSync(path.join(resolved, 'pyproject.toml'))) {
                techStack.push('python');
                if (fs.existsSync(path.join(resolved, 'pytest.ini'))) testFrameworks.push('pytest');
                buildTool = 'pip';
            }

            // 检测 Java 项目
            if (fs.existsSync(path.join(resolved, 'pom.xml'))) {
                techStack.push('java');
                buildTool = 'maven';
            } else if (fs.existsSync(path.join(resolved, 'build.gradle')) ||
                       fs.existsSync(path.join(resolved, 'build.gradle.kts'))) {
                techStack.push('java');
                buildTool = 'gradle';
            }

            // 检测配置文件
            for (const f of ['vite.config.ts', 'vite.config.js', 'jest.config.ts', 'vitest.config.ts']) {
                if (fs.existsSync(path.join(resolved, f))) configFiles.push(f);
            }

            const now = new Date().toISOString();
            const fact = this.projectFactsStore.upsert({
                workspacePath: resolved,
                techStack: [...new Set(techStack)],
                testFrameworks: [...new Set(testFrameworks)],
                directoryConventions: {sourceDir, testDir, configFiles},
                buildTool,
                inferredAt: now,
                updatedAt: now,
            });

            return fact;
        } catch (err) {
            console.error(`[memory] collectProjectFacts error: ${getErrorMessage(err)}`);
            return null;
        }
    }

    /**
     * 构建给定 workspace 的 prompt 增强上下文
     *
     * 组合用户画像、项目特征与按任务相关度召回的记忆笔记，生成结构化的上下文文本。
     * @param queryPrompt - 当前任务 prompt（用于 Top-K 记忆召回的相关度评分）
     * 返回空字符串表示无可用记忆。
     */
    buildContextEnrichment(workspacePath: string, queryPrompt?: string): string {
        const parts: string[] = [];

        const profile = this.userProfileStore.get();
        if (profile.language) {
            parts.push(`- User language: ${profile.language}`);
        }
        if (profile.codingStyle.indentStyle) {
            parts.push(`- Code style: ${profile.codingStyle.indentStyle} indent`);
        }
        if (Object.keys(profile.frameworkPreferences).length > 0) {
            const prefs = Object.entries(profile.frameworkPreferences)
                .map(([k, v]) => `${k}: ${v}`)
                .join(', ');
            parts.push(`- Framework preferences: ${prefs}`);
        }
        if (profile.preferredPatterns.length > 0) {
            parts.push(`- Known patterns: ${profile.preferredPatterns.join(', ')}`);
        }

        // 确保项目特征已收集
        let facts = this.projectFactsStore.getByPath(workspacePath);
        if (!facts) {
            facts = this.collectProjectFacts(workspacePath) ?? undefined;
        }
        if (facts) {
            parts.push(`- Tech stack: ${facts.techStack.join(', ')}`);
            if (facts.testFrameworks.length > 0) {
                parts.push(`- Test frameworks: ${facts.testFrameworks.join(', ')}`);
            }
            parts.push(`- Source dir: ${facts.directoryConventions.sourceDir}, Test dir: ${facts.directoryConventions.testDir}`);
            parts.push(`- Build tool: ${facts.buildTool}`);
        }

        // 按当前任务相关度召回 Top-K 记忆笔记（避免全量注入挤占上下文）
        const relevantNotes = this.notesStore.retrieveRelevant(queryPrompt ?? '', workspacePath, 5);
        for (const note of relevantNotes) {
            parts.push(`- Memory (${note.source}): ${note.content}`);
        }

        return parts.join('\n');
    }

    // === 公开 API ===

    getUserProfile(): UserProfile {
        return this.userProfileStore.get();
    }

    updateUserProfile(partial: Partial<Omit<UserProfile, 'id'>>): UserProfile {
        return this.userProfileStore.update(partial);
    }

    getProjectFacts(workspacePath: string): ProjectFact | undefined {
        return this.projectFactsStore.getByPath(workspacePath);
    }

    getFeedbackLog(limit?: number): FeedbackEntry[] {
        return this.feedbackLogStore.list(limit);
    }

    addFeedback(entry: Omit<FeedbackEntry, 'id' | 'timestamp'>): FeedbackEntry {
        return this.feedbackLogStore.add(entry);
    }

    /** 获取 store 实例（供路由直接使用） */
    get userProfile() { return this.userProfileStore; }
    get projectFacts() { return this.projectFactsStore; }
    get feedbackLog() { return this.feedbackLogStore; }
    get notes() { return this.notesStore; }
}
