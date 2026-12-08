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
});
