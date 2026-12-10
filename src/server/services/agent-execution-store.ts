/**
 * @file Agent Execution Store
 * @description Agent执行存储服务 - 管理Agent执行记录的持久化
 *
 * 功能：
 * - 按需求隔离存储（每个需求独立目录）
 * - 支持执行记录的CRUD操作
 * - 存储Agent思考过程、子任务状态、执行日志
 */

import {v4 as uuid} from 'uuid';
import {join, dirname} from 'path';
import {mkdir, writeFile, readFile, readdir, unlink, rename} from 'fs/promises';
import {existsSync} from 'fs';
import {APP_DATA_DIR} from '../utils/constants.js';
import type {
    ExecutionStep,
    SubTask,
    AgentThought,
    AgentExecutionSummary,
    AgentExecution,
} from '../../types/agent-execution.js';

/** 当执行步骤为空时，摘要中使用的默认总步数 */
const DEFAULT_TOTAL_STEPS = 5;

/**
 * Windows 上 fs.rename 常因杀毒软件 / Windows Search 索引服务瞬时锁定目标文件而失败
 * （EPERM / EBUSY 等）。这类锁定是瞬时的，重试通常即可成功。
 */
const RETRYABLE_RENAME_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);
/** rename 重试次数上限（含首次调用） */
const RENAME_MAX_ATTEMPTS = 5;
/** rename 重试基础退避（ms），按指数递增：30, 60, 120, 240 */
const RENAME_BASE_DELAY_MS = 30;

/**
 * 对从磁盘读取的对象做最小限度的结构校验。
 * 不校验每个字段类型，仅确保关键字段存在且类型基本正确。
 */
function isAgentExecution(value: unknown): value is AgentExecution {
    if (typeof value !== 'object' || value === null) return false;
    const obj = value as Record<string, unknown>;
    return typeof obj.id === 'string'
        && typeof obj.requirementId === 'string'
        && typeof obj.workspacePath === 'string'
        && typeof obj.status === 'string'
        && Array.isArray(obj.thoughts)
        && Array.isArray(obj.subTasks)
        && Array.isArray(obj.steps)
        && Array.isArray(obj.logs);
}

/**
 * Agent执行存储服务
 *
 * 注意：该类不应被外部直接实例化。请使用 {@link getAgentExecutionStore} 获取单例。
 */
export class AgentExecutionStore {
    private basePath: string;
    /** 每个 executionId 的写操作队列，串行化读-改-写避免并发覆盖/读到截断文件 */
    private writeQueues = new Map<string, Promise<unknown>>();

    private constructor() {
        this.basePath = join(APP_DATA_DIR, 'agent-executions');
    }

    /**
     * 把操作排入指定 executionId 的写队列，保证同一 execution 的写操作串行执行
     */
    private async enqueue<T>(executionId: string, task: () => Promise<T>): Promise<T> {
        const prev = this.writeQueues.get(executionId) || Promise.resolve();
        const next = prev.then(() => task()).finally(() => {
            // 只在当前任务仍是队尾时清理，避免误删后续任务
            if (this.writeQueues.get(executionId) === next) {
                this.writeQueues.delete(executionId);
            }
        });
        this.writeQueues.set(executionId, next);
        return next;
    }

    /**
     * 获取执行记录的存储路径
     */
    private getExecutionPath(executionId: string): string {
        return join(this.basePath, `${executionId}.json`);
    }

    /**
     * 内部保存方法：直接写文件，调用方必须已经处于写队列中或确保串行。
     */
    private async saveInternal(execution: AgentExecution): Promise<void> {
        const filePath = this.getExecutionPath(execution.id);
        const dir = dirname(filePath);

        // mkdir recursive 是幂等的，无需先 existsSync 检查
        await mkdir(dir, {recursive: true});

        execution.updatedAt = new Date().toISOString();
        // 原子写：先写临时文件再 rename，避免写一半被并发 get() 读到截断的 JSON。
        // agent 执行（尤其模型 tool_use 反复出错时）会高频更新 thoughts/logs，
        // 非原子 writeFile 会触发 "Unexpected end of JSON input"。
        const tmpPath = `${filePath}.${process.pid}.tmp`;
        await writeFile(tmpPath, JSON.stringify(execution, null, 2), 'utf-8');
        // rename 走带重试的封装：Windows 上杀软/索引服务会瞬时锁定文件导致 EPERM。
        await this.renameWithRetry(tmpPath, filePath);
    }

    /**
     * 对 fs.rename 做有限次重试。
     *
     * Windows 上杀毒软件、Windows Search 索引服务会在文件刚落盘时瞬时锁定，
     * 导致 rename 报 EPERM / EBUSY。这类锁定通常几十毫秒内释放，重试 1-2 次即可成功。
     * 仅在 {@link RETRYABLE_RENAME_ERRORS} 列出的瞬时错误码上重试，其余错误立即抛出。
     */
    private async renameWithRetry(src: string, dest: string): Promise<void> {
        for (let attempt = 1; attempt <= RENAME_MAX_ATTEMPTS; attempt++) {
            try {
                return await rename(src, dest);
            } catch (err) {
                const code = (err as NodeJS.ErrnoException).code;
                const retryable = typeof code === 'string' && RETRYABLE_RENAME_ERRORS.has(code);
                if (!retryable || attempt === RENAME_MAX_ATTEMPTS) {
                    throw err;
                }
                // 指数退避：30, 60, 120, 240 ms
                const delay = RENAME_BASE_DELAY_MS * Math.pow(2, attempt - 1);
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
    }

    /**
     * 创建新执行记录
     */
    async create(data: Omit<AgentExecution, 'id' | 'createdAt' | 'updatedAt' | 'subTasks' | 'thoughts' | 'logs' | 'steps'>): Promise<AgentExecution> {
        const now = new Date().toISOString();
        const execution: AgentExecution = {
            id: uuid(),
            ...data,
            subTasks: [],
            thoughts: [],
            logs: [],
            steps: [],
            createdAt: now,
            updatedAt: now,
        };

        await this.saveInternal(execution);
        return execution;
    }

    /**
     * 获取执行记录
     */
    async get(executionId: string): Promise<AgentExecution | null> {
        const filePath = this.getExecutionPath(executionId);

        if (!existsSync(filePath)) {
            return null;
        }

        try {
            const content = await readFile(filePath, 'utf-8');
            const parsed = JSON.parse(content);
            if (!isAgentExecution(parsed)) {
                console.warn(`[agent-execution-store] Corrupted execution file: ${filePath}`);
                return null;
            }
            return parsed;
        } catch (err) {
            console.warn(`[agent-execution-store] Failed to read execution ${executionId}: ${err instanceof Error ? err.message : err}`);
            return null;
        }
    }

    /**
     * 列出所有执行记录
     */
    async list(): Promise<AgentExecutionSummary[]> {
        if (!existsSync(this.basePath)) {
            return [];
        }

        try {
            const files = await readdir(this.basePath);
            const executions: AgentExecutionSummary[] = [];

            for (const file of files) {
                if (!file.endsWith('.json')) continue;

                const filePath = join(this.basePath, file);
                try {
                    const content = await readFile(filePath, 'utf-8');
                    const execution = JSON.parse(content);
                    if (!isAgentExecution(execution)) {
                        console.warn(`[agent-execution-store] Skipping corrupted file: ${filePath}`);
                        continue;
                    }

                    const completedCount = execution.subTasks.filter(t => t.status === 'completed').length;

                    // 计算当前执行的步骤
                    const totalSteps = execution.steps.length || DEFAULT_TOTAL_STEPS;
                    const currentStep = execution.steps.findIndex(s => s.status === 'running') + 1 ||
                        execution.steps.filter(s => s.status === 'completed').length + 1;

                    executions.push({
                        id: execution.id,
                        requirementId: execution.requirementId,
                        requirementNumber: execution.requirementNumber,
                        requirementTitle: execution.requirementTitle,
                        workspacePath: execution.workspacePath,
                        status: execution.status,
                        createdAt: execution.createdAt,
                        updatedAt: execution.updatedAt,
                        subTasksCount: execution.subTasks.length,
                        completedSubTasks: completedCount,
                        currentStep,
                        totalSteps,
                    });
                } catch (err) {
                    console.warn(`[agent-execution-store] Failed to list file ${filePath}: ${err instanceof Error ? err.message : err}`);
                }
            }

            // 按创建时间倒序
            return executions.sort((a, b) =>
                new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
            );
        } catch (err) {
            console.warn(`[agent-execution-store] Failed to list executions: ${err instanceof Error ? err.message : err}`);
            return [];
        }
    }

    /**
     * 删除执行记录
     */
    async delete(executionId: string): Promise<boolean> {
        const filePath = this.getExecutionPath(executionId);

        if (!existsSync(filePath)) {
            return false;
        }

        try {
            await unlink(filePath);
            return true;
        } catch (err) {
            console.warn(`[agent-execution-store] Failed to delete execution ${executionId}: ${err instanceof Error ? err.message : err}`);
            return false;
        }
    }

    /**
     * 更新执行状态
     */
    async updateStatus(executionId: string, status: AgentExecution['status']): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.status = status;
            await this.saveInternal(execution);
        });
    }

    /**
     * 更新会话指针，传 undefined 表示清空（同时清空引擎标记）。
     * @param sessionId - 会话 id（只在 engineId 对应的引擎内有效）
     * @param engineId - 产生该会话的引擎 id（claude / codex / pi）；续接判定依赖它
     */
    async updateSessionId(executionId: string, sessionId: string | undefined, engineId?: string): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.sessionId = sessionId;
            execution.sessionEngine = sessionId ? engineId : undefined;
            await this.saveInternal(execution);
        });
    }

    /** 更新上下文用量（引擎报告的真实 usage；每次模型响应覆盖） */
    async updateContextUsage(executionId: string, usedTokens: number, contextWindow: number): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) return;
            execution.contextUsage = {usedTokens, contextWindow, updatedAt: new Date().toISOString()};
            await this.saveInternal(execution);
        });
    }

    /**
     * 累加 token 用量（v2 成本闭环）。
     * 每次模型响应的原始 token 拆分**累加**（非覆盖，同一次执行多轮/多次 runBridge 均计入）；
     * costUsd 由调用方（coordinator）按模型定价估算后传入，无定价时缺省。
     */
    async addTokenUsage(
        executionId: string,
        usage: {inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; costUsd?: number},
    ): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) return;
            const prev = execution.tokenUsage;
            execution.tokenUsage = {
                inputTokens: (prev?.inputTokens ?? 0) + (usage.inputTokens ?? 0),
                outputTokens: (prev?.outputTokens ?? 0) + (usage.outputTokens ?? 0),
                cacheReadTokens: (prev?.cacheReadTokens ?? 0) + (usage.cacheReadTokens ?? 0),
                cacheWriteTokens: (prev?.cacheWriteTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
                ...(usage.costUsd !== undefined || prev?.costUsd !== undefined
                    ? {costUsd: Math.round(((prev?.costUsd ?? 0) + (usage.costUsd ?? 0)) * 1e4) / 1e4}
                    : {}),
                updatedAt: new Date().toISOString(),
            };
            await this.saveInternal(execution);
        });
    }

    /**
     * 更新整个执行记录（供 coordinator 等内部模块使用）。
     * 写操作会进入队列以保证并发安全。
     */
    async updateFull(execution: AgentExecution): Promise<void> {
        return this.enqueue(execution.id, async () => {
            await this.saveInternal(execution);
        });
    }

    /**
     * 添加思考过程
     */
    async addThought(executionId: string, thought: AgentThought): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.thoughts.push(thought);
            await this.saveInternal(execution);
        });
    }

    /**
     * 添加日志
     */
    async addLog(executionId: string, log: string): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.logs.push(log);
            await this.saveInternal(execution);
        });
    }

    /**
     * 清空执行日志（`/clear` 命令：界面与服务端同时清空，避免刷新后旧日志回灌）
     */
    async clearLogs(executionId: string): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.logs = [];
            await this.saveInternal(execution);
        });
    }

    /**
     * 运行中的用户回复入队：写入 pendingReplies，不落对话日志。
     * 消费时由 drainPendingReplies 统一写入，保证上屏时机=执行时机。
     */
    async queueReply(executionId: string, message: string): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.pendingReplies = [...(execution.pendingReplies ?? []), message];
            await this.saveInternal(execution);
        });
    }

    /**
     * 消费排队回复：逐条写入 user 日志（JSON 格式）并清空队列。
     * @returns 本次消费的消息（保持入队顺序；无排队时为空数组）
     */
    async drainPendingReplies(executionId: string): Promise<string[]> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            const pending = execution.pendingReplies ?? [];
            if (pending.length === 0) return [];

            for (const message of pending) {
                execution.logs.push(JSON.stringify({type: 'user', content: message}));
            }
            execution.pendingReplies = [];
            await this.saveInternal(execution);
            return pending;
        });
    }

    /**
     * 编辑排队回复（按下标）。越界抛错 —— 消费/并发删除会让索引失效，
     * 前端收到错误后刷新列表即可自愈。
     */
    async updatePendingReply(executionId: string, index: number, message: string): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }
            const pending = execution.pendingReplies ?? [];
            if (index < 0 || index >= pending.length) {
                throw new Error('排队消息不存在（可能已被消费或删除）');
            }
            pending[index] = message;
            execution.pendingReplies = [...pending];
            await this.saveInternal(execution);
        });
    }

    /**
     * 删除排队回复（按下标，不想让执行的消息直接移出队列）。越界抛错同上。
     */
    async deletePendingReply(executionId: string, index: number): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }
            const pending = execution.pendingReplies ?? [];
            if (index < 0 || index >= pending.length) {
                throw new Error('排队消息不存在（可能已被消费或删除）');
            }
            execution.pendingReplies = pending.filter((_, i) => i !== index);
            await this.saveInternal(execution);
        });
    }

    /**
     * 更新子任务状态
     */
    async updateSubTask(executionId: string, subTaskId: string, updates: Partial<SubTask>): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            const subTask = execution.subTasks.find(t => t.id === subTaskId);
            if (!subTask) {
                throw new Error(`SubTask not found: ${subTaskId}`);
            }

            Object.assign(subTask, updates);
            await this.saveInternal(execution);
        });
    }

    /**
     * 设置子任务列表
     */
    async setSubTasks(executionId: string, subTasks: SubTask[]): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.subTasks = subTasks;
            await this.saveInternal(execution);
        });
    }

    /**
     * 添加单个子任务
     */
    async addSubTask(executionId: string, subTask: SubTask): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.subTasks.push(subTask);
            await this.saveInternal(execution);
        });
    }

    /**
     * 更新执行步骤
     */
    async updateSteps(executionId: string, steps: ExecutionStep[]): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            execution.steps = steps;
            await this.saveInternal(execution);
        });
    }

    /**
     * 更新单个步骤
     */
    async updateStep(executionId: string, stepIndex: number, step: ExecutionStep): Promise<void> {
        return this.enqueue(executionId, async () => {
            const execution = await this.get(executionId);
            if (!execution) {
                throw new Error(`Execution not found: ${executionId}`);
            }

            if (!execution.steps[stepIndex]) {
                execution.steps[stepIndex] = step;
            } else {
                Object.assign(execution.steps[stepIndex], step);
            }

            await this.saveInternal(execution);
        });
    }

    static #instance: AgentExecutionStore | null = null;

    static getInstance(): AgentExecutionStore {
        if (!AgentExecutionStore.#instance) {
            AgentExecutionStore.#instance = new AgentExecutionStore();
        }
        return AgentExecutionStore.#instance;
    }
}
