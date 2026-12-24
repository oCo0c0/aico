/**
 * @module agent-log-parse.test
 * @description 结构化日志行解析器测试：assistant（最终答复）新形态 + 既有 kind 回归
 *   + tool_use/tool_result 配对 + 增量解析器身份稳定。
 */
import {describe, it, expect} from 'vitest';
import {toLogMessages, createLogParser} from './agent-log-parse';

describe('parseLine：assistant 最终答复', () => {
    it('{type:"assistant"} → kind assistant', () => {
        const msgs = toLogMessages([JSON.stringify({type: 'assistant', content: '编译通过。汇总：…'})]);
        expect(msgs).toHaveLength(1);
        expect(msgs[0].kind).toBe('assistant');
        expect(msgs[0].content).toBe('编译通过。汇总：…');
    });

    it('assistant 不并入输出组（LogViewer 渲染为独立答复气泡的前提）', () => {
        const msgs = toLogMessages([
            '输出片段1',
            JSON.stringify({type: 'assistant', content: '最终答复'}),
            '输出片段2',
        ]);
        expect(msgs.map(m => m.kind)).toEqual(['output', 'assistant', 'output']);
    });
});

describe('parseLine：assistant 与前一条 output 重复时原位替换', () => {
    // 服务端终态把最后一段正文提升为 {type:'assistant'}（最终答复的显式标记），与紧邻其前的
    // 纯文本 output 行逐字相同（看板曾显示两个一模一样的「输出」「答复」块）。解析器把那条
    // output 原位替换为答复：答复保留在末尾作总结，重复消失，不动已有下标。
    const ANSWER = '已改为 LIKE 语义，编译通过。\n\n## 修正内容\n\n- TbBankAccountMapper.xml';

    it('紧邻前一条 output 内容相同（首尾空白差异不计）→ 该 output 原位变为 assistant，总数不变', () => {
        const msgs = toLogMessages([
            '开始分析',
            JSON.stringify({type: 'tool_use', toolName: 'Edit'}),
            JSON.stringify({type: 'tool_result', content: 'ok'}),
            `  ${ANSWER}  `, // 服务端写 output 用原文，写 assistant 用 trim 后文本
            JSON.stringify({type: 'assistant', content: ANSWER}),
        ]);
        expect(msgs.map(m => m.kind)).toEqual(['output', 'tool', 'assistant']);
        expect(msgs[2].content).toBe(ANSWER);
    });

    it('答复超长被服务端截断（16000+…）→ 按前缀匹配同样替换', () => {
        const long = 'x'.repeat(20000);
        const msgs = toLogMessages([
            long,
            JSON.stringify({type: 'assistant', content: `${'x'.repeat(16000)}…`}),
        ]);
        expect(msgs.map(m => m.kind)).toEqual(['assistant']);
    });

    it('前一条 output 内容不同 → assistant 照常追加（不是重复）', () => {
        const msgs = toLogMessages([
            '中间叙述一段',
            JSON.stringify({type: 'assistant', content: '最终答复与中间叙述不同'}),
        ]);
        expect(msgs.map(m => m.kind)).toEqual(['output', 'assistant']);
    });

    it('前一条是 thinking（答复走 reasoning 通道）→ 照常追加', () => {
        const msgs = toLogMessages([
            JSON.stringify({type: 'thinking', content: '汇总说在思考里'}),
            JSON.stringify({type: 'assistant', content: '汇总说在思考里'}),
        ]);
        expect(msgs.map(m => m.kind)).toEqual(['thinking', 'assistant']);
    });

    it('增量流式路径（createLogParser）同样替换：先喂到 output，再追加 assistant 行，历史对象引用稳定', () => {
        const parser = createLogParser();
        const before = parser.feed(['开始', ANSWER]);
        expect(before.map(m => m.kind)).toEqual(['output', 'output']);
        const after = parser.feed(['开始', ANSWER, JSON.stringify({type: 'assistant', content: ANSWER})]);
        expect(after.map(m => m.kind)).toEqual(['output', 'assistant']);
        expect(after[0]).toBe(before[0]); // 未变消息身份复用（React.memo 依赖）
        expect(after[1]).not.toBe(before[1]); // 被替换的消息换新引用
    });
});

describe('parseLine：既有形态回归', () => {
    it('user / thinking / error / warning / output 映射', () => {
        const msgs = toLogMessages([
            JSON.stringify({type: 'user', content: '任务'}),
            JSON.stringify({type: 'thinking', content: '思考中'}),
            JSON.stringify({type: 'error', content: '出错'}),
            JSON.stringify({type: 'warning', content: '警告'}),
            JSON.stringify({type: 'output', content: '输出'}),
            '纯文本行',
        ]);
        expect(msgs.map(m => m.kind)).toEqual(['user', 'thinking', 'error', 'warning', 'output', 'output']);
    });

    it('旧格式 **User:** 前缀 → user', () => {
        const msgs = toLogMessages(['**User:** 做一下']);
        expect(msgs[0].kind).toBe('user');
    });

    it('tool_use + tool_result 按 id 配对为 tool 消息', () => {
        const msgs = toLogMessages([
            JSON.stringify({type: 'tool_use', toolName: 'Bash', toolUseId: 't1', toolInput: '{}'}),
            JSON.stringify({type: 'tool_result', toolUseId: 't1', isError: false, content: 'ok'}),
        ]);
        expect(msgs).toHaveLength(1);
        expect(msgs[0].kind).toBe('tool');
        expect(msgs[0].tool?.state).toBe('ok');
        expect(msgs[0].tool?.result).toBe('ok');
    });

    it('中断收敛：synthetic 结果把工具行置为 stopped，真实结果可再覆盖', () => {
        const parser = createLogParser();
        const use = JSON.stringify({type: 'tool_use', toolName: 'Bash', toolUseId: 't1'});
        const syn = JSON.stringify({type: 'tool_result', toolUseId: 't1', synthetic: true, reason: 'interrupted', content: '已中断'});
        const real = JSON.stringify({type: 'tool_result', toolUseId: 't1', isError: false, content: '其实完成了'});
        parser.feed([use]);
        const afterSynthetic = parser.feed([use, syn]);
        const stopped = afterSynthetic.find(m => m.kind === 'tool');
        expect(stopped?.tool?.state).toBe('stopped');
        expect(stopped?.tool?.stopReason).toBe('interrupted');
        const afterReal = parser.feed([use, syn, real]);
        const final = afterReal.find(m => m.kind === 'tool');
        expect(final?.tool?.state).toBe('ok');
    });
});

describe('createLogParser：增量身份稳定', () => {
    it('追加 assistant 行后既有消息对象身份不变', () => {
        const parser = createLogParser();
        const first = parser.feed(['第一段输出']);
        const second = parser.feed(['第一段输出', JSON.stringify({type: 'assistant', content: '答复'})]);
        expect(second).toHaveLength(2);
        expect(second[0]).toBe(first[0]); // 引用相等 → 下游 memo 跳过重渲染
        expect(second[1].kind).toBe('assistant');
    });
});
