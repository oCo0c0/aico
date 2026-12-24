/**
 * @file transcript 单元测试
 * @description 执行日志 → 纯文本会话纪要（fork 端点继承上下文 / 跨引擎延续的材料）
 */

import {describe, it, expect} from 'vitest';
import {buildTranscript, DEFAULT_TRANSCRIPT_CHARS} from './transcript.js';

describe('buildTranscript', () => {
    it('结构化日志：user/assistant 保留、tool_use 只留名字、thinking/tool_result 剔除', () => {
        const logs = [
            JSON.stringify({type: 'user', content: '帮我修个 bug'}),
            JSON.stringify({type: 'thinking', content: '内部思考不该出现'}),
            JSON.stringify({type: 'tool_use', toolName: 'Edit'}),
            JSON.stringify({type: 'tool_result', content: '编辑结果正文不该出现'}),
            JSON.stringify({type: 'output', content: '已修复，改动见 src/x.ts'}),
        ];
        const out = buildTranscript(logs);
        expect(out).toContain('用户：帮我修个 bug');
        expect(out).toContain('（工具调用：Edit）');
        expect(out).toContain('助手：已修复，改动见 src/x.ts');
        expect(out).not.toContain('内部思考不该出现');
        expect(out).not.toContain('编辑结果正文不该出现');
    });

    it('纯文本日志行按助手叙述保留', () => {
        const out = buildTranscript(['开始执行', '完成']);
        expect(out).toContain('助手：开始执行');
        expect(out).toContain('助手：完成');
    });

    it('超过 maxChars 截取最近片段并带省略标记', () => {
        const logs = [JSON.stringify({type: 'user', content: 'A'.repeat(300)})];
        const out = buildTranscript(logs, 100);
        expect(out.startsWith('…（更早内容已省略）')).toBe(true);
        expect(out.length).toBeLessThanOrEqual('…（更早内容已省略）\n\n'.length + 100);
        // 保留的是尾部（最近的）
        expect(out.endsWith('A'.repeat(100))).toBe(true);
    });

    it('默认上限 40k：不足时不加省略前缀', () => {
        const logs = [JSON.stringify({type: 'user', content: '短内容'})];
        const out = buildTranscript(logs);
        expect(out).toBe('用户：短内容');
        expect(DEFAULT_TRANSCRIPT_CHARS).toBe(40_000);
    });

    it('空行/空白内容跳过', () => {
        const logs = [JSON.stringify({type: 'user', content: '   '}), '   '];
        expect(buildTranscript(logs)).toBe('');
    });

    it('终态提升的 assistant 行与紧邻其前的正文 output 重复 → 只保留一份（不双份挤占尾部预算）', () => {
        const answer = '已改为 LIKE 语义，编译通过。';
        const logs = [
            '先分析一下',
            JSON.stringify({type: 'tool_use', toolName: 'Edit'}),
            answer, // 流式期间写入的纯文本 output 行
            JSON.stringify({type: 'assistant', content: answer}), // 终态提升的答复标记行
        ];
        const out = buildTranscript(logs);
        expect(out.split(answer).length - 1).toBe(1);
        expect(out).toBe(`助手：先分析一下\n\n（工具调用：Edit）\n\n助手：${answer}`);
    });

    it('assistant 行与前一行的内容不同（答复走 thinking 通道）→ 照常保留', () => {
        const out = buildTranscript([
            '中间叙述',
            JSON.stringify({type: 'assistant', content: '最终总结'}),
        ]);
        expect(out).toBe('助手：中间叙述\n\n助手：最终总结');
    });
});
