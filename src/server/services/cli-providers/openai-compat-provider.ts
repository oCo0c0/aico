/**
 * @module openai-compat-provider
 * @description OpenAI 兼容端点执行引擎 —— 自建 agent loop 的 CLI Provider。
 *
 * 面向 models.json 中 protocol='openai-compat' 的自定义供应商记录
 * （DeepSeek / Kimi / GLM / Qwen / OpenRouter / Groq 等兼容 chat/completions 的端点）。
 *
 * 架构：
 * - agent loop：POST {baseUrl}/chat/completions（非流式），finish_reason=tool_calls 时
 *   执行工具并回传结果继续循环；finish_reason=stop 输出文本收尾。
 * - 工具面：平台 REST 网关（GET {platform}/tools 目录 + POST {platform}/call 执行，
 *   x-api-key 认证）——与 pi 扩展消费方式同构。网关未就绪时降级为纯对话。
 * - usage：响应自带 usage 直报（prompt/completion tokens + cached 拆分），
 *   对接 v2 成本闭环（estimateCostUsd）。
 * - 会话：无引擎侧会话文件（canResumeSession=false，上层明确降级为摘要延续）。
 *
 * 设计文档：docs/plans/2026-12-10-openai-compat-engine.md
 */

import {getErrorMessage} from '../../utils/error-utils.js';
import {getMcpGateway} from '../../platform/mcp-gateway.js';
import type {CLIProvider,
    CLIProviderCapabilities,
    CLIProviderInput,
    CLIProviderModelConnection,
    CLIProviderOptions,
    CLIProviderResult,
    CLIProviderStatus,
    McpServerInfo,
    SkillInfo,
} from './types.js';
import type {LlmUsage} from '../../../shared/model-provider-contract.js';
import type {ModelEntry} from '../../../shared/model-provider-contract.js';

/** 无显式 maxTurns 时的 loop 上限（防失控） */
const DEFAULT_MAX_TURNS = 25;
/** 平台工具调用单次超时 */
const TOOL_CALL_TIMEOUT_MS = 120_000;
/** 模型请求超时（流式/长思考可能较慢） */
const CHAT_TIMEOUT_MS = 300_000;
/** 429/5xx 最大重试次数 */
const MAX_CHAT_RETRIES = 2;
/** 退避基准时长（毫秒） */
const RETRY_BASE_DELAY_MS = 1_000;

/** OpenAI 工具定义（chat/completions 的 tools 参数元素） */
interface OpenAITool {
    type: 'function';
    function: {
        name: string;
        description?: string;
        parameters?: Record<string, unknown>;
    };
}

/** OpenAI 消息（agent loop 的 messages 数组元素，松联合） */
type OpenAIMessage =
    | { role: 'system'; content: string }
    | { role: 'user'; content: string }
    | {
        role: 'assistant';
        content: string | null;
        tool_calls?: Array<{
            id: string;
            type: 'function';
            function: { name: string; arguments: string };
        }>;
        reasoning_content?: string;
    }
    | { role: 'tool'; tool_call_id: string; content: string };

/** chat/completions 响应（本引擎用到的字段子集） */
interface ChatCompletionResponse {
    choices?: Array<{
        message?: {
            role?: string;
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{
                id?: string;
                type?: string;
                function?: { name?: string; arguments?: string };
            }>;
        };
        finish_reason?: string;
    }>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
    };
    error?: { message?: string };
}

/** 平台工具目录条目（GET /tools 返回元素） */
interface PlatformToolDef {
    name: string;
    label?: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
}

/** 带超时的 fetch（AbortSignal 组合） */
async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    // 外部 signal 与超时联动：外部中止时同步中止本请求
    const external = init.signal;
    const onExternalAbort = () => controller.abort();
    external?.addEventListener('abort', onExternalAbort, {once: true});
    try {
        return await fetch(url, {...init, signal: controller.signal});
    } finally {
        clearTimeout(timer);
        external?.removeEventListener('abort', onExternalAbort);
    }
}

/**
 * OpenAI 兼容端点执行引擎
 */
export class OpenAICompatProvider implements CLIProvider {
    readonly id = 'openai-compat';
    readonly label = 'OpenAI Compatible';

    readonly capabilities: CLIProviderCapabilities = {
        supportsPermission: false,
        supportsRuntimeSkills: false,
        supportsRuntimeMcp: true, // 支持按 input.mcpServers 过滤平台 REST 面工具白名单
        supportsMaxTurns: true,
        supportsReasoningEffort: false,
        supportsExtendedThinking: false,
        supportsCustomEndpoint: true, // 自己就是自定义端点引擎
    };

    readonly defaultModelSettings = {
        model: undefined,
        streaming: true,
    };

    /** 当前激活的自定义供应商记录（CLIRunnerService 注入） */
    private modelRecord: CLIProviderModelConnection | null = null;
    /** 模型元数据（从 models.json 记录解析，供 contextWindow 上报；由 setModelRecord 时可选传入） */
    private modelEntry: ModelEntry | null = null;

    setModelRecord(rec: CLIProviderModelConnection | null): void {
        this.modelRecord = rec;
    }

    /** 注入模型元数据（contextWindow 上报用；可选，CLIRunnerService 路由时调用） */
    setModelEntry(entry: ModelEntry | null): void {
        this.modelEntry = entry;
    }

    async detect(): Promise<CLIProviderStatus> {
        // 引擎本身无本地 CLI 依赖：配置了 baseUrl+key 即可用
        const rec = this.modelRecord;
        if (rec?.baseUrl && rec?.apiKey) {
            return {available: true, version: 'http', path: rec.baseUrl};
        }
        return {available: false, error: '需在模型供应商页配置 Base URL 与 API Key（protocol=openai-compat）'};
    }

    async initialize(): Promise<void> {
        // 无子进程/连接需要预热
    }

    async loadSkills(): Promise<SkillInfo[]> {
        return [];
    }

    async loadMcpServers(): Promise<McpServerInfo[]> {
        return [];
    }

    canResumeSession(): boolean {
        // 无引擎侧会话文件；上层明确降级为摘要延续
        return false;
    }

    async dispose(): Promise<void> {
        // 无常驻资源
    }

    confirmPermission(): void {
        // 不支持权限确认
    }

    /**
     * 执行一次 agent 任务（chat/completions tool loop）
     */
    async run(input: CLIProviderInput, options?: CLIProviderOptions): Promise<CLIProviderResult> {
        const rec = this.modelRecord;
        if (!rec?.baseUrl || !rec?.apiKey) {
            return {
                exitCode: 1,
                stdout: '',
                stderr: 'openai-compat 引擎未配置：需在模型供应商页填写 Base URL 与 API Key',
            };
        }
        const model = options?.model || rec.defaultModel || 'gpt-4o-mini';
        const baseUrl = rec.baseUrl.replace(/\/+$/, '');
        const maxTurns = Math.max(1, Math.min(input.maxTurns ?? DEFAULT_MAX_TURNS, 100));

        // 平台工具目录（网关未就绪 → 无工具纯对话）
        const platform = getMcpGateway().getPlatformEndpoint();
        const allowedServers = extractAllowedMcpServers(input.mcpServers);
        const tools = platform ? await this.loadPlatformTools(platform, allowedServers, options?.signal) : [];
        if (platform && tools.length === 0) {
            options?.onError?.('[openai-compat] 平台工具目录为空，本轮以纯对话模式运行');
        }

        // 消息历史：system + user
        const messages: OpenAIMessage[] = [
            {role: 'system', content: this.buildSystemPrompt(input, tools.length > 0)},
            {role: 'user', content: input.prompt},
        ];

        let stdout = '';
        const usageTotal: Required<Pick<LlmUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>> = {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
        };
        let aborted = false;
        let lastErrorMessage = '';
        let completed = false; // stop 分支已执行（模型自然收尾）

        for (let turn = 0; turn < maxTurns; turn++) {
            if (options?.signal?.aborted) {
                aborted = true;
                break;
            }

            // 上下文窗口保护：按 maxHistoryMessages 裁剪中间历史（保留 system + 首条 user + 完整 tool_calls/tool 对）
            const requestMessages = trimMessages(messages, input.maxHistoryMessages);
            const wantStream = options?.streaming !== false;
            let streamedContent = false;
            let streamedThinking = false;

            let data: ChatCompletionResponse;
            try {
                data = await this.chatCompletion(
                    baseUrl,
                    rec.apiKey!,
                    model,
                    requestMessages,
                    tools,
                    options?.signal,
                    wantStream
                        ? {
                            onContentDelta: (chunk) => {
                                streamedContent = true;
                                stdout += chunk;
                                options?.onOutput?.(chunk);
                            },
                            onReasoningDelta: (chunk) => {
                                streamedThinking = true;
                                options?.onOutput?.(chunk, {type: 'thinking'});
                            },
                        }
                        : undefined,
                );
            } catch (err) {
                if (options?.signal?.aborted) {
                    aborted = true;
                    break;
                }
                lastErrorMessage = getErrorMessage(err);
                break;
            }

            // HTTP 错误（chatCompletion 内已转可读 message）
            if (data.error && !data.choices?.length) {
                lastErrorMessage = data.error.message ?? '端点返回错误';
                break;
            }

            const choice = data.choices?.[0];
            const message = choice?.message;
            const finishReason = choice?.finish_reason ?? 'stop';

            // usage 累计 + meta 上报（每轮一次）
            const u = data.usage;
            if (u) {
                const inputTok = u.prompt_tokens ?? 0;
                const outputTok = u.completion_tokens ?? 0;
                const cacheRead = u.prompt_tokens_details?.cached_tokens ?? 0;
                usageTotal.inputTokens += inputTok;
                usageTotal.outputTokens += outputTok;
                usageTotal.cacheReadTokens += cacheRead;
                const used = u.total_tokens ?? (inputTok + outputTok);
                if (used > 0) {
                    options?.onOutput?.('', {
                        type: 'usage',
                        usedTokens: used,
                        contextWindow: this.modelEntry?.contextWindow ?? 0,
                        inputTokens: inputTok,
                        outputTokens: outputTok,
                        cacheReadTokens: cacheRead,
                    });
                }
            }

            // 思考内容（GLM / DeepSeek R1 类端点的 reasoning_content 字段；流式已逐片输出时跳过重复发送）
            if (message?.reasoning_content && !streamedThinking) {
                options?.onOutput?.(`\n${message.reasoning_content}\n`, {type: 'thinking'});
            }

            // 工具调用轮：执行全部 tool_calls 后继续循环
            if (finishReason === 'tool_calls' && message?.tool_calls?.length) {
                messages.push({
                    role: 'assistant',
                    content: message.content ?? null,
                    tool_calls: message.tool_calls.map((tc) => ({
                        id: tc.id ?? `call_${turn}`,
                        type: 'function',
                        function: {
                            name: tc.function?.name ?? '',
                            arguments: tc.function?.arguments ?? '{}',
                        },
                    })),
                    ...(message.reasoning_content ? {reasoning_content: message.reasoning_content} : {}),
                });

                for (const tc of message.tool_calls) {
                    const toolUseId = tc.id ?? `call_${turn}`;
                    const toolName = tc.function?.name ?? '';
                    let toolArgs: Record<string, unknown> = {};
                    try {
                        toolArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) as Record<string, unknown> : {};
                    } catch {
                        toolArgs = {};
                    }
                    options?.onOutput?.('', {
                        type: 'tool_use',
                        toolName,
                        toolInput: toolArgs,
                        toolUseId,
                    });

                    const result = platform
                        ? await this.callPlatformTool(platform, toolName, toolArgs, options?.signal)
                        : {ok: false, text: '平台工具面未就绪（无工具执行通道）'};

                    options?.onOutput?.(result.text, {
                        type: 'tool_result',
                        toolUseId,
                        isError: !result.ok,
                    });

                    messages.push({
                        role: 'tool',
                        tool_call_id: toolUseId,
                        content: result.text,
                    });
                }
                continue; // 下一轮模型调用
            }

            // 收尾轮：输出文本（流式已逐片输出时跳过重复累加）
            if (message?.content && !streamedContent) {
                stdout += message.content;
                options?.onOutput?.(message.content);
            }
            completed = true;
            break;
        }

        // 循环耗尽仍未收尾（最后一轮还是 tool_calls）→ maxTurnsReached
        // 语义与 claude/codex 引擎一致：不是失败，会话已持久化，上层可带着同一上下文再跑一批。
        // 本引擎的上下文在应用侧 messages 数组里，续跑由上层摘要延续机制承接（canResumeSession=false）。
        const maxTurnsReached = !completed && !aborted && !lastErrorMessage;

        if (lastErrorMessage) {
            options?.onError?.(lastErrorMessage);
            return {exitCode: 1, stdout, stderr: lastErrorMessage, aborted, usage: this.toLlmUsage(usageTotal)};
        }

        return {
            exitCode: 0,
            stdout,
            stderr: '',
            aborted,
            ...(maxTurnsReached ? {maxTurnsReached: true} : {}),
            usage: this.toLlmUsage(usageTotal),
        };
    }

    private toLlmUsage(total: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): LlmUsage {
        const usage: LlmUsage = {
            inputTokens: total.inputTokens,
            outputTokens: total.outputTokens,
            cacheReadTokens: total.cacheReadTokens,
            cacheWriteTokens: total.cacheWriteTokens,
        };
        return usage;
    }

    /**
     * 构建系统提示词（workspace 上下文 + 工具规范）
     */
    private buildSystemPrompt(input: CLIProviderInput, hasTools: boolean): string {
        const cwd = input.cwd ?? options_cwd();
        const parts: string[] = [
            '你是 Aico 工作台内的软件工程 Agent，在用户的 workspace 中完成开发任务。',
            `当前工作目录：${cwd}`,
        ];
        if (hasTools) {
            parts.push(
                '',
                '# 工具使用',
                '- 你拥有一组平台工具（文件读写、命令执行、需求/MCP 工具等）。需要读写文件或执行命令时必须调用工具，不要臆造文件内容。',
                '- 参数遵循工具 schema 的 JSON 格式；工具失败时可修正参数重试。',
                '- 任务完成后用简短中文总结改动点，不要复述工具输出原文。',
            );
        }
        if (input.skills && input.skills !== 'all' && input.skills.length > 0) {
            parts.push('', `本次可用技能提示：${input.skills.join('、')}`);
        }
        return parts.join('\n');
    }

    /** 拉取平台工具目录并转为 OpenAI tools 格式 */
    private async loadPlatformTools(
        platform: { url: string; apiKey?: string },
        allowedServers?: string[],
        signal?: AbortSignal,
    ): Promise<OpenAITool[]> {
        try {
            const query = allowedServers && allowedServers.length > 0
                ? `?servers=${encodeURIComponent(allowedServers.join(','))}`
                : '';
            const resp = await fetchWithTimeout(
                `${platform.url}/tools${query}`,
                {headers: this.platformHeaders(platform.apiKey), signal},
                15_000,
            );
            if (!resp.ok) return [];
            // 平台 REST 面顶层返回数组（res.json(visible.map(...))）；兼容 {tools:[...]} 包装形态
            const raw = await resp.json() as PlatformToolDef[] | { tools?: PlatformToolDef[] };
            const list = Array.isArray(raw) ? raw : (raw.tools ?? []);
            return list
                .filter((t) => typeof t.name === 'string' && t.name)
                .map((t) => ({
                    type: 'function' as const,
                    function: {
                        name: t.name,
                        description: t.description ?? t.label ?? t.name,
                        parameters: t.inputSchema && Object.keys(t.inputSchema).length > 0
                            ? t.inputSchema
                            : {type: 'object', properties: {}},
                    },
                }));
        } catch {
            return [];
        }
    }

    /** 调用平台工具 */
    private async callPlatformTool(
        platform: { url: string; apiKey?: string },
        name: string,
        args: Record<string, unknown>,
        signal?: AbortSignal,
    ): Promise<{ ok: boolean; text: string }> {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), TOOL_CALL_TIMEOUT_MS);
            const onAbort = () => controller.abort();
            signal?.addEventListener('abort', onAbort, {once: true});
            let resp: Response;
            try {
                resp = await fetch(`${platform.url}/call`, {
                    method: 'POST',
                    headers: {...this.platformHeaders(platform.apiKey), 'Content-Type': 'application/json'},
                    body: JSON.stringify({name, args}),
                    signal: controller.signal,
                });
            } finally {
                clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
            }
            if (!resp.ok) {
                const detail = await resp.text().catch(() => '');
                return {ok: false, text: `工具 ${name} 调用失败（HTTP ${resp.status}）：${detail.slice(0, 500)}`};
            }
            const data = await resp.json() as { text?: string; isError?: boolean; error?: string };
            if (data.error) {
                return {ok: false, text: `工具 ${name} 错误：${data.error}`};
            }
            return {ok: data.isError !== true, text: data.text || '(工具无输出)'};
        } catch (err) {
            if (signal?.aborted) return {ok: false, text: '(已中止)'};
            return {ok: false, text: `工具 ${name} 调用异常：${getErrorMessage(err)}`};
        }
    }

    /** 平台面请求头（x-api-key 认证 + x-aico-client CSRF 标识：服务端要求 /api 写请求带此头） */
    private platformHeaders(apiKey?: string): Record<string, string> {
        const headers: Record<string, string> = {'x-aico-client': '1'};
        if (apiKey) headers['x-api-key'] = apiKey;
        return headers;
    }

    /** 单轮 chat/completions 调用（支持 SSE 流式增量解析 + 429/5xx 指数退避重试） */
    private async chatCompletion(
        baseUrl: string,
        apiKey: string,
        model: string,
        messages: OpenAIMessage[],
        tools: OpenAITool[],
        signal?: AbortSignal,
        streamCallbacks?: {
            onContentDelta?: (chunk: string) => void;
            onReasoningDelta?: (chunk: string) => void;
        },
    ): Promise<ChatCompletionResponse> {
        const useStream = Boolean(streamCallbacks);
        const bodyPayload = JSON.stringify({
            model,
            messages,
            ...(tools.length > 0 ? {tools, tool_choice: 'auto'} : {}),
            ...(useStream ? {stream: true, stream_options: {include_usage: true}} : {}),
        });

        let resp!: Response;
        for (let attempt = 0; attempt <= MAX_CHAT_RETRIES; attempt++) {
            try {
                resp = await fetchWithTimeout(
                    `${baseUrl}/chat/completions`,
                    {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${apiKey}`,
                            ...(useStream ? {Accept: 'text/event-stream, application/json'} : {}),
                        },
                        body: bodyPayload,
                        signal,
                    },
                    CHAT_TIMEOUT_MS,
                );
            } catch (err) {
                throw new Error(`无法访问 ${baseUrl}/chat/completions：${getErrorMessage(err)}`);
            }

            const retryable = resp.status === 429 || (resp.status >= 500 && resp.status <= 504);
            if (retryable && attempt < MAX_CHAT_RETRIES && !signal?.aborted) {
                const retryAfterSec = Number(resp.headers?.get?.('retry-after'));
                const delayMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
                    ? Math.min(retryAfterSec * 1000, 15_000)
                    : RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
                await sleepWithAbort(delayMs, signal);
                continue;
            }
            break;
        }

        if (!resp.ok) {
            const bodyText = await resp.text().catch(() => '');
            let detail = bodyText.slice(0, 300);
            try {
                detail = (JSON.parse(bodyText) as ChatCompletionResponse).error?.message ?? detail;
            } catch { /* 保留原文 */ }
            const hint = resp.status === 401
                ? 'API Key 无效或已过期'
                : resp.status === 404
                    ? '端点路径或模型不存在（检查 Base URL 是否以 /v1 结尾、模型名是否正确）'
                    : resp.status === 429
                        ? '触发限流（429），稍后重试或降低并发'
                        : `HTTP ${resp.status}`;
            const err = new Error(`模型调用失败（${hint}）${detail ? `：${detail}` : ''}`) as Error & { status?: number };
            err.status = resp.status;
            throw err;
        }

        const contentType = resp.headers?.get?.('content-type') ?? '';
        if (useStream && contentType.includes('text/event-stream') && resp.body) {
            return await parseSseChatCompletion(resp.body, streamCallbacks!);
        }
        return await resp.json() as ChatCompletionResponse;
    }
}

/** 默认 cwd（无 input.cwd 时） */
function options_cwd(): string {
    return process.cwd();
}

/** 从 input.mcpServers 提取平台网关白名单 server 名（兼容 HTTP 网关 ?servers= 与直挂 map key） */
function extractAllowedMcpServers(mcpServers?: CLIProviderInput['mcpServers']): string[] | undefined {
    if (!mcpServers || Object.keys(mcpServers).length === 0) return undefined;
    const names = new Set<string>();
    for (const [key, cfg] of Object.entries(mcpServers)) {
        if (cfg && cfg.type === 'http' && typeof cfg.url === 'string') {
            try {
                const u = new URL(cfg.url);
                const param = u.searchParams.get('servers');
                if (param) {
                    for (const s of param.split(',').map((v) => v.trim()).filter(Boolean)) {
                        names.add(s);
                    }
                    continue;
                }
            } catch { /* 非法 URL 时忽略 */ }
            // 未带 ?servers= 表示允许全量上游
            return undefined;
        }
        names.add(key);
    }
    return names.size > 0 ? Array.from(names) : undefined;
}

/** 按 maxHistoryMessages 裁剪消息历史：保留 system + 首条 user，并避免截断 assistant(tool_calls)/tool 成对消息 */
function trimMessages(messages: OpenAIMessage[], maxHistoryMessages?: number): OpenAIMessage[] {
    if (!maxHistoryMessages || maxHistoryMessages <= 0 || messages.length <= maxHistoryMessages) {
        return messages;
    }
    const headCount = Math.min(2, messages.length); // system + 初始 user
    const head = messages.slice(0, headCount);
    const budget = Math.max(1, maxHistoryMessages - headCount);
    let startIdx = Math.max(headCount, messages.length - budget);
    // 避免把孤立的 role='tool' 留在裁剪边界开头（OpenAI 协议要求 tool 前必须紧跟带 tool_calls 的 assistant）
    while (startIdx < messages.length && messages[startIdx].role === 'tool') {
        startIdx++;
    }
    return [...head, ...messages.slice(startIdx)];
}

/** 可中止的延时等待 */
function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        signal?.addEventListener('abort', onAbort, {once: true});
    });
}

/** 解析 OpenAI 兼容 SSE 流式响应，实时回调内容与思考增量并聚合为标准 ChatCompletionResponse */
async function parseSseChatCompletion(
    body: ReadableStream<Uint8Array>,
    callbacks: { onContentDelta?: (chunk: string) => void; onReasoningDelta?: (chunk: string) => void },
): Promise<ChatCompletionResponse> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason: string | undefined;
    let usage: ChatCompletionResponse['usage'];
    const toolCallsByIdx = new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>();

    const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        let chunk: {
            choices?: Array<{
                delta?: {
                    content?: string | null;
                    reasoning_content?: string | null;
                    tool_calls?: Array<{
                        index?: number;
                        id?: string;
                        type?: string;
                        function?: { name?: string; arguments?: string };
                    }>;
                };
                finish_reason?: string | null;
            }>;
            usage?: ChatCompletionResponse['usage'];
        };
        try {
            chunk = JSON.parse(payload);
        } catch {
            return;
        }
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) return;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta;
        if (!delta) return;
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
            reasoning += delta.reasoning_content;
            callbacks.onReasoningDelta?.(delta.reasoning_content);
        }
        if (typeof delta.content === 'string' && delta.content) {
            content += delta.content;
            callbacks.onContentDelta?.(delta.content);
        }
        if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                const existing = toolCallsByIdx.get(idx) ?? {
                    id: tc.id ?? `call_${idx}`,
                    type: tc.type ?? 'function',
                    function: {name: '', arguments: ''},
                };
                if (tc.id) existing.id = tc.id;
                if (tc.type) existing.type = tc.type;
                if (tc.function?.name) existing.function.name += tc.function.name;
                if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
                toolCallsByIdx.set(idx, existing);
            }
        }
    };

    try {
        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, {stream: true});
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';
            for (const line of lines) processLine(line);
        }
        if (buffer.trim()) processLine(buffer);
    } finally {
        reader.releaseLock();
    }

    const toolCalls = Array.from(toolCallsByIdx.entries())
        .sort(([a], [b]) => a - b)
        .map(([, tc]) => tc);

    return {
        choices: [{
            message: {
                role: 'assistant',
                content: content || null,
                ...(reasoning ? {reasoning_content: reasoning} : {}),
                ...(toolCalls.length > 0 ? {tool_calls: toolCalls} : {}),
            },
            finish_reason: finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop'),
        }],
        ...(usage ? {usage} : {}),
    };
}
