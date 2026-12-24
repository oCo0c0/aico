/**
 * @file log-turns 单元测试
 * @description 对话型日志的轮次分段：用户消息切轮、轮内最后 assistant 为答复、
 *              过程/尾部切分、开头无用户消息的轮次、统计。
 */

import {describe, it, expect} from 'vitest';
import {buildTurnBlocks, isConversational, summarizeProcess, type LogSegment} from './log-turns';
import type {LogMessageData} from '../components/LogMessage';

let seq = 0;
/** 构造单条消息段（index 全局递增，模拟原始数组下标） */
function single(kind: LogMessageData['kind'], content: string): LogSegment {
    return {type: 'single', message: {kind, content}, index: seq++};
}
/** 构造连续输出组 */
function outputs(...contents: string[]): LogSegment[] {
    const start = seq;
    const seg: LogSegment = {type: 'outputGroup', messages: contents.map(c => ({kind: 'output', content: c})), start};
    seq += contents.length;
    return [seg];
}
/** 重置下标计数（每个用例独立） */
function reset() {
    seq = 0;
}

describe('isConversational', () => {
    it('无 user/assistant（计划/执行页日志）→ false', () => {
        reset();
        expect(isConversational([...outputs('a', 'b'), single('tool', 'Bash')])).toBe(false);
    });
    it('含 user 或 assistant → true', () => {
        reset();
        expect(isConversational([single('user', '任务')])).toBe(true);
        expect(isConversational([single('assistant', '答复')])).toBe(true);
    });
});

describe('buildTurnBlocks', () => {
    it('空 → 空', () => {
        expect(buildTurnBlocks([])).toEqual([]);
    });

    it('标准轮次：user → 过程（输出/工具/思考交错） → 答复', () => {
        reset();
        const segs: LogSegment[] = [
            single('user', '修复登录 bug'),
            ...outputs('先看代码'),
            single('tool', 'Bash'),
            single('thinking', '想一想'),
            ...outputs('再改映射'),
            single('tool', 'Edit'),
            single('assistant', '已修复，编译通过。'),
        ];
        const turns = buildTurnBlocks(segs);
        expect(turns).toHaveLength(1);
        expect(turns[0].key).toBe(0);
        expect(turns[0].user?.message.kind).toBe('user');
        expect(turns[0].process.map(s => s.type === 'single' ? s.message.kind : `out(${s.messages.length})`))
            .toEqual(['out(1)', 'tool', 'thinking', 'out(1)', 'tool']);
        expect(turns[0].answer?.content).toBe('已修复，编译通过。');
        expect(turns[0].tail).toEqual([]);
    });

    it('开头无用户消息的前导段 → key -1 的轮次（无 user，无答复）', () => {
        reset();
        const turns = buildTurnBlocks([
            ...outputs('🖼️ 图片已映射'),
            single('user', '任务'),
            single('assistant', '答复'),
        ]);
        expect(turns).toHaveLength(2);
        expect(turns[0].key).toBe(-1);
        expect(turns[0].user).toBeUndefined();
        expect(turns[0].process).toHaveLength(1);
        expect(turns[1].key).toBe(1);
        expect(turns[1].answer?.content).toBe('答复');
    });

    it('进行中（无 assistant）→ answer 缺省，全部在过程里', () => {
        reset();
        const turns = buildTurnBlocks([single('user', '任务'), ...outputs('开始'), single('tool', 'Bash')]);
        expect(turns[0].answer).toBeUndefined();
        expect(turns[0].process).toHaveLength(2);
    });

    it('答复之后还有错误行 → 进 tail（始终可见），不进过程', () => {
        reset();
        const turns = buildTurnBlocks([
            single('user', '任务'),
            single('assistant', '答复'),
            single('error', '后续出错'),
        ]);
        expect(turns[0].answer?.content).toBe('答复');
        expect(turns[0].tail.map(s => s.type === 'single' && s.message.kind)).toEqual(['error']);
        expect(turns[0].process).toEqual([]);
    });

    it('一轮内多个 assistant → 最后一个为答复，更早的留在过程里', () => {
        reset();
        const turns = buildTurnBlocks([
            single('user', '任务'),
            single('assistant', '中间总结'),
            single('tool', 'Bash'),
            single('assistant', '最终总结'),
        ]);
        expect(turns[0].answer?.content).toBe('最终总结');
        expect(turns[0].process.map(s => s.type === 'single' && s.message.kind)).toEqual(['assistant', 'tool']);
    });

    it('多轮对话 → 每条用户消息开启新轮；key 为用户消息下标', () => {
        reset();
        const segs: LogSegment[] = [
            single('user', '第一问'),
            single('assistant', '第一答'),
            single('user', '第二问'),
            single('tool', 'Bash'),
            single('assistant', '第二答'),
        ];
        const turns = buildTurnBlocks(segs);
        expect(turns.map(t => t.key)).toEqual([0, 2]);
        expect(turns.map(t => t.answer?.content)).toEqual(['第一答', '第二答']);
        expect(turns[1].process).toHaveLength(1);
    });

    it('直接答复（user 后紧接 assistant，无过程）→ process 空', () => {
        reset();
        const turns = buildTurnBlocks([single('user', '问'), single('assistant', '答')]);
        expect(turns[0].process).toEqual([]);
        expect(turns[0].answer?.content).toBe('答');
    });
});

describe('summarizeProcess', () => {
    it('统计工具/输出/思考条数', () => {
        reset();
        const stats = summarizeProcess([
            ...outputs('a', 'b', 'c'),
            single('tool', 'Bash'),
            single('tool', 'Edit'),
            single('thinking', '想'),
            single('error', 'x'),
        ]);
        expect(stats).toEqual({tools: 2, outputs: 3, thinking: 1});
    });
});
