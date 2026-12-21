/**
 * @file OpenAICompatProvider 单元测试
 * @description mock fetch 验证 agent loop 核心行为：
 *              tool_calls 循环 / 平台工具执行 / usage 上报 / abort / 平台面降级
 */

import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {OpenAICompatProvider} from './openai-compat-provider.js';
import {getMcpGateway, resetMcpGateway} from '../../platform/mcp-gateway.js';
import {MCPRegistryService} from '../mcp-registry-service.js';
import type {CLIProviderInput, CLIProviderOptions} from './types.js';

/** 构造 OpenAI chat/completions 响应 */
function chatResponse(
    message: Record<string, unknown>,
    finishReason: string,
    usage: Record<string, unknown> = {prompt_tokens: 100, completion_tokens: 50, total_tokens: 150},
): unknown {
    return {
        choices: [{message, finish_reason: finishReason}],
        usage,
    };
}

/** mock fetch 序列（按调用顺序出队）；Response 带 text/json */
function mockFetchSequence(responses: Array<{ status?: number; body: unknown }>): void {
    const queue = [...responses];
    vi.stubGlobal('fetch', vi.fn(async () => {
        const next = queue.shift();
        if (!next) throw new Error('unexpected extra fetch');
        const status = next.status ?? 200;
        const bodyText = JSON.stringify(next.body);
        return {
            ok: status >= 200 && status < 300,
            status,
            json: async () => next.body,
            text: async () => bodyText,
        } as unknown as Response;
    }));
}

/** 带平台网关端点的 provider（fetch 全 mock，不真正打 HTTP） */
function makeProvider(): OpenAICompatProvider {
    const provider = new OpenAICompatProvider();
    provider.setModelRecord({
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        defaultModel: 'test-model',
    });
    return provider;
}

/** 收集 meta 事件 */
function makeOptions(overrides?: Partial<CLIProviderOptions>): { options: CLIProviderOptions; events: Array<Record<string, unknown>>; texts: string[] } {
    const events: Array<Record<string, unknown>> = [];
    const texts: string[] = [];
    return {
        events,
        texts,
        options: {
            workspacePath: 'D:/tmp/ws',
            onOutput: (data, meta) => {
                if (meta) events.push(meta);
                else texts.push(data);
            },
            ...overrides,
        },
    };
}

describe('OpenAICompatProvider', () => {
    beforeEach(() => {
        resetMcpGateway();
        // 注意：平台 REST 面端点用 setPlatformEndpoint（setEndpoint 是 MCP HTTP 面）
        getMcpGateway(new MCPRegistryService()).setPlatformEndpoint('http://127.0.0.1:3000/api/platform');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        resetMcpGateway();
        vi.restoreAllMocks();
    });

    it('capabilities：支持 maxTurns 与自定义端点，不支持权限确认/思考/推理强度', () => {
        const caps = makeProvider().capabilities;
        expect(caps.supportsMaxTurns).toBe(true);
        expect(caps.supportsCustomEndpoint).toBe(true);
        expect(caps.supportsPermission).toBe(false);
        expect(caps.supportsExtendedThinking).toBe(false);
        expect(caps.supportsReasoningEffort).toBe(false);
    });

    it('纯对话：finish_reason=stop 直接输出文本并上报 usage', async () => {
        mockFetchSequence([
            {body: {tools: []}}, // /tools 目录请求
            {body: chatResponse({role: 'assistant', content: '你好，世界'}, 'stop')},
        ]);
        const provider = makeProvider();
        const {options, texts, events} = makeOptions();
        const result = await provider.run({prompt: '打个招呼'} as CLIProviderInput, options);

        expect(result.exitCode).toBe(0);
        expect(texts.join('')).toBe('你好，世界');
        // usage meta：inputTokens/outputTokens 来自 OpenAI usage 字段
        const usage = events.find((e) => e.type === 'usage') as Record<string, number> | undefined;
        expect(usage).toBeDefined();
        expect(usage!.inputTokens).toBe(100);
        expect(usage!.outputTokens).toBe(50);
        expect(result.usage?.inputTokens).toBe(100);
        expect(result.usage?.outputTokens).toBe(50);
        expect(result.maxTurnsReached).toBeFalsy();
    });

    it('tool loop：第一轮 tool_calls → 执行平台工具 → 结果回传 → 第二轮 stop', async () => {
        mockFetchSequence([
            // 平台工具目录请求（GET /tools，loop 前拉取）
            {body: {tools: [{name: 'workspace__read_file', description: 'read', label: 'read', inputSchema: {type: 'object'}}]}},
            // 第一轮：模型要求调用工具
            {
                body: chatResponse({
                    role: 'assistant',
                    content: null,
                    tool_calls: [{
                        id: 'call_1',
                        type: 'function',
                        function: {name: 'workspace__read_file', arguments: '{"path":"a.txt"}'},
                    }],
                }, 'tool_calls'),
            },
            // 平台工具调用（POST /call）
            {body: {text: 'file content here', isError: false}},
            // 第二轮：模型拿到工具结果后收尾
            {body: chatResponse({role: 'assistant', content: '文件内容是：file content here'}, 'stop')},
        ]);
        const provider = makeProvider();
        const {options, texts, events} = makeOptions();
        const result = await provider.run({prompt: '读一下 a.txt'} as CLIProviderInput, options);

        expect(result.exitCode).toBe(0);
        expect(texts.join('')).toContain('file content here');
        // tool_use / tool_result 事件上报（coordinator 据此生成执行步骤）
        const toolUse = events.find((e) => e.type === 'tool_use') as Record<string, unknown> | undefined;
        const toolResult = events.find((e) => e.type === 'tool_result') as Record<string, unknown> | undefined;
        expect(toolUse?.toolName).toBe('workspace__read_file');
        expect(toolUse?.toolUseId).toBe('call_1');
        expect(toolResult?.toolUseId).toBe('call_1');
        expect(toolResult?.isError).toBe(false);
        // 两轮 usage 均上报并汇总到 result.usage
        expect(result.usage?.inputTokens).toBe(200);
        expect(result.usage?.outputTokens).toBe(100);
    });

    it('平台面不可用：降级为纯对话（无 tools 参数）且不 crash', async () => {
        resetMcpGateway(); // 无端点
        mockFetchSequence([
            {body: chatResponse({role: 'assistant', content: 'plain reply'}, 'stop')},
        ]);
        const provider = makeProvider();
        const {options, texts} = makeOptions();
        const result = await provider.run({prompt: 'hi'} as CLIProviderInput, options);
        expect(result.exitCode).toBe(0);
        expect(texts.join('')).toBe('plain reply');
    });

    it('HTTP 401：返回 exitCode 1 且 stderr 指引 key 无效', async () => {
        mockFetchSequence([
            {body: {tools: []}}, // /tools 目录请求（失败静默降级）
            {status: 401, body: {error: {message: 'bad key'}}},
        ]);
        const provider = makeProvider();
        const {options} = makeOptions();
        const result = await provider.run({prompt: 'hi'} as CLIProviderInput, options);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain('API Key');
    });

    it('maxTurns 达到上限：maxTurnsReached=true（会话已持久化语义）', async () => {
        // 每轮都返回 tool_calls，2 轮上限打满（loop 前先消费一次 /tools）
        mockFetchSequence([
            {body: {tools: [{name: 'f', description: 'f', inputSchema: {type: 'object'}}]}},
            {body: chatResponse({role: 'assistant', content: null, tool_calls: [{id: 'c1', type: 'function', function: {name: 'f', arguments: '{}'}}]}, 'tool_calls')},
            {body: {text: 'r1', isError: false}},
            {body: chatResponse({role: 'assistant', content: null, tool_calls: [{id: 'c2', type: 'function', function: {name: 'f', arguments: '{}'}}]}, 'tool_calls')},
            {body: {text: 'r2', isError: false}},
        ]);
        const provider = makeProvider();
        const {options} = makeOptions();
        const result = await provider.run({prompt: 'loop', maxTurns: 2} as CLIProviderInput, options);
        expect(result.maxTurnsReached).toBe(true);
        expect(result.exitCode).toBe(0);
    });

    it('abort：中断后返回 aborted=true', async () => {
        const controller = new AbortController();
        vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { signal?: AbortSignal }) => {
            // 模拟慢响应 + 响应 abort
            return new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            });
        }));
        const provider = makeProvider();
        const {options} = makeOptions({signal: controller.signal});
        const promise = provider.run({prompt: 'hi'} as CLIProviderInput, options);
        controller.abort();
        const result = await promise;
        expect(result.aborted).toBe(true);
    });

    it('reasoning_content（GLM/DeepSeek R1 类字段）上报为 thinking 事件', async () => {
        mockFetchSequence([
            {body: {tools: []}},
            {body: chatResponse({role: 'assistant', content: '答案', reasoning_content: '思考过程...'}, 'stop')},
        ]);
        const provider = makeProvider();
        const {options, events} = makeOptions();
        await provider.run({prompt: 'hi'} as CLIProviderInput, options);
        const thinking = events.find((e) => e.type === 'thinking');
        expect(thinking).toBeDefined();
    });

    it('SSE 流式响应：增量透传 reasoning_content 与 content 并汇总 usage', async () => {
        const ssePayload = [
            'data: {"choices":[{"delta":{"reasoning_content":"先想一下"}}]}',
            '',
            'data: {"choices":[{"delta":{"content":"你好"}}]}',
            '',
            'data: {"choices":[{"delta":{"content":"，世界"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
            '',
            'data: [DONE]',
            '',
        ].join('\n');
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(encoder.encode(ssePayload));
                controller.close();
            },
        });
        let callIdx = 0;
        vi.stubGlobal('fetch', vi.fn(async () => {
            callIdx++;
            if (callIdx === 1) {
                return {ok: true, status: 200, json: async () => ({tools: []}), text: async () => '{"tools":[]}'} as unknown as Response;
            }
            return {
                ok: true,
                status: 200,
                headers: new Headers({'content-type': 'text/event-stream'}),
                body: stream,
                text: async () => ssePayload,
            } as unknown as Response;
        }));
        const provider = makeProvider();
        const {options, texts, events} = makeOptions({streaming: true});
        const result = await provider.run({prompt: 'hi'} as CLIProviderInput, options);

        expect(result.exitCode).toBe(0);
        expect(texts.join('')).toBe('你好，世界');
        expect(events.some((e) => e.type === 'thinking')).toBe(true);
        expect(result.usage?.inputTokens).toBe(10);
        expect(result.usage?.outputTokens).toBe(5);
    });

    it('input.mcpServers 白名单透传到平台 /tools?servers= 查询', async () => {
        const urls: string[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            urls.push(url);
            if (urls.length === 1) {
                return {ok: true, status: 200, json: async () => [], text: async () => '[]'} as unknown as Response;
            }
            return {
                ok: true,
                status: 200,
                json: async () => chatResponse({role: 'assistant', content: 'ok'}, 'stop'),
                text: async () => '{}',
            } as unknown as Response;
        }));
        const provider = makeProvider();
        const {options} = makeOptions();
        await provider.run({
            prompt: 'hi',
            mcpServers: {'adw-platform': {type: 'http', url: 'http://127.0.0.1:3000/api/mcp?servers=ones,github'}},
        }, options);

        expect(urls[0]).toBe('http://127.0.0.1:3000/api/platform/tools?servers=ones%2Cgithub');
    });
});
