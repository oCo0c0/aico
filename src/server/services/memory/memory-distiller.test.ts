/**
 * @file memory-distiller 单元测试
 * @description 覆盖四道闸门与解析/指纹纯函数：信号判定、契约解析宽容度、
 *              指纹去重的鲁棒性（措辞/路径差异不误判重复，结论不同不误判相同）、限流冷却。
 */

import {describe, it, expect} from 'vitest';
import {
    buildDistillPrompt,
    countToolErrors,
    dedupeMemories,
    isAutoNotesAllowed,
    memoryFingerprint,
    parseDistilledMemories,
    shouldDistill,
    trimLogsForDistill,
    AUTO_NOTES_COOLDOWN_MS,
    MAX_AUTO_NOTES_PER_WORKSPACE,
    MAX_CONTENT_LENGTH,
    MIN_CONFIDENCE,
    type DistilledMemory,
} from './memory-distiller.js';

function mem(content: string, tags: string[] = [], confidence = 0.9): DistilledMemory {
    return {content, tags, confidence};
}

describe('memoryFingerprint', () => {
    it('相同内容指纹相同', () => {
        expect(memoryFingerprint('构建前需先执行 pnpm install')).toBe(memoryFingerprint('构建前需先执行 pnpm install'));
    });

    it('措辞微调（增虚词、换标点）指纹相同', () => {
        const a = memoryFingerprint('The build fails when the lockfile is outdated');
        const b = memoryFingerprint('build fails when lockfile outdated.');
        expect(a).toBe(b);
    });

    it('词形变化（fails/fail）视为不同：去重优先不误杀不同结论，漏去重可接受', () => {
        const a = memoryFingerprint('build fails when lockfile outdated');
        const b = memoryFingerprint('build fail when lockfile outdated');
        expect(a).not.toBe(b);
    });

    it('路径与版本号差异不影响指纹（易变细节被归一化）', () => {
        const a = memoryFingerprint('D:\\proj\\node_modules 过旧，需删除后重装 node 22.1.0');
        const b = memoryFingerprint('C:\\other\\node_modules 过旧，需删除后重装 node 20.18');
        expect(a).toBe(b);
    });

    it('结论不同指纹不同', () => {
        const a = memoryFingerprint('测试必须用 vitest run，不能用 jest');
        const b = memoryFingerprint('测试必须用 jest，不能用 vitest run');
        expect(a).not.toBe(b);
    });

    it('空串指纹为空', () => {
        expect(memoryFingerprint('')).toBe('');
        expect(memoryFingerprint('...')).toBe('');
    });
});

describe('shouldDistill（信号闸门）', () => {
    const base = {executionId: 'e1', taskTitle: 't', logs: 'some log', toolErrorCount: 0};

    it('失败/中止且有日志 → 提炼', () => {
        expect(shouldDistill({...base, status: 'failed'})).toBe(true);
        expect(shouldDistill({...base, status: 'aborted'})).toBe(true);
    });

    it('失败但日志为空 → 跳过（没素材）', () => {
        expect(shouldDistill({...base, status: 'failed', logs: '  '})).toBe(false);
    });

    it('成功且工具反复出错（≥3）→ 提炼', () => {
        expect(shouldDistill({...base, status: 'completed', toolErrorCount: 3})).toBe(true);
        expect(shouldDistill({...base, status: 'completed', toolErrorCount: 2})).toBe(false);
    });

    it('成功且日志含用户纠正信号 → 提炼', () => {
        expect(shouldDistill({...base, status: 'completed', logs: '用户：不对，应该用 pnpm'})).toBe(true);
    });

    it('顺利成功 → 跳过（不浪费 light 调用）', () => {
        expect(shouldDistill({...base, status: 'completed', logs: 'read file\nedit file\ndone'})).toBe(false);
    });
});

describe('parseDistilledMemories（契约解析）', () => {
    it('标准 {memories:[...]} 形态', () => {
        const out = parseDistilledMemories('{"memories":[{"content":"构建前需先 pnpm install","tags":["build"],"confidence":0.9}]}');
        expect(out).toHaveLength(1);
        expect(out[0].content).toBe('构建前需先 pnpm install');
        expect(out[0].tags).toEqual(['build']);
    });

    it('带代码块围栏 + 前后解释文字也能解析', () => {
        const raw = '好的，提炼如下：\n```json\n[{"content":"lockfile 过旧会导致安装失败","tags":["Lockfile"],"confidence":0.8}]\n```\n以上。';
        const out = parseDistilledMemories(raw);
        expect(out).toHaveLength(1);
        expect(out[0].tags).toEqual(['lockfile']);
    });

    it('空数组 → 无记忆（模型判定无可学）', () => {
        expect(parseDistilledMemories('{"memories":[]}')).toEqual([]);
        expect(parseDistilledMemories('[]')).toEqual([]);
    });

    it('低置信度/过短/字段缺失的条目被丢弃', () => {
        const raw = JSON.stringify([
            {content: '这条置信度太低了不会入库', tags: [], confidence: 0.3},
            {content: '短', tags: [], confidence: 0.9},
            {tags: [], confidence: 0.9},
            {content: 'confidence 缺省按 0 处理也会被丢弃', tags: []},
        ]);
        expect(parseDistilledMemories(raw)).toEqual([]);
    });

    it('confidence 为字符串数字也能归一化；超长内容截断', () => {
        const long = 'x'.repeat(MAX_CONTENT_LENGTH + 50);
        const out = parseDistilledMemories(JSON.stringify([
            {content: long, tags: [], confidence: '0.88'},
        ]));
        expect(out).toHaveLength(1);
        expect(out[0].confidence).toBe(0.88);
        expect(out[0].content).toHaveLength(MAX_CONTENT_LENGTH);
    });

    it('超过单次上限（2 条）的候选被截断', () => {
        const raw = JSON.stringify([1, 2, 3].map((i) => ({content: `结论编号 ${i} 需要先配置环境变量`, tags: [], confidence: 0.9})));
        expect(parseDistilledMemories(raw)).toHaveLength(2);
    });

    it('非 JSON 输出安全返回空', () => {
        expect(parseDistilledMemories('模型跑题了，没有任何 JSON')).toEqual([]);
        expect(parseDistilledMemories('')).toEqual([]);
    });

    it('置信度阈值边界：等于 MIN_CONFIDENCE 保留', () => {
        const out = parseDistilledMemories(JSON.stringify([{content: '边界置信度的结论需要被保留下来', tags: [], confidence: MIN_CONFIDENCE}]));
        expect(out).toHaveLength(1);
    });
});

describe('dedupeMemories（去重闸门）', () => {
    it('与既有指纹重复的候选被丢弃', () => {
        const existing = new Set([memoryFingerprint('测试必须用 vitest run')]);
        const {kept, deduped} = dedupeMemories([mem('测试必须用 vitest run'), mem('部署前要先构建产物')], existing);
        expect(kept).toHaveLength(1);
        expect(kept[0].content).toBe('部署前要先构建产物');
        expect(deduped).toBe(1);
    });

    it('同批次内自重复去重', () => {
        const {kept, deduped} = dedupeMemories([mem('结论 A 相同'), mem('结论 A 相同')], new Set());
        expect(kept).toHaveLength(1);
        expect(deduped).toBe(1);
    });

    it('无重复全部保留', () => {
        const {kept, deduped} = dedupeMemories([mem('结论一'), mem('结论二')], new Set());
        expect(kept).toHaveLength(2);
        expect(deduped).toBe(0);
    });
});

describe('isAutoNotesAllowed（限流闸门）', () => {
    const now = Date.parse('2026-12-21T10:00:00Z');

    it('达到上限 → 拒绝', () => {
        expect(isAutoNotesAllowed(MAX_AUTO_NOTES_PER_WORKSPACE, undefined, now)).toBe(false);
    });

    it('冷却期内 → 拒绝', () => {
        const last = new Date(now - AUTO_NOTES_COOLDOWN_MS + 1000).toISOString();
        expect(isAutoNotesAllowed(0, last, now)).toBe(false);
    });

    it('冷却期外/首次 → 允许', () => {
        expect(isAutoNotesAllowed(0, undefined, now)).toBe(true);
        const last = new Date(now - AUTO_NOTES_COOLDOWN_MS).toISOString();
        expect(isAutoNotesAllowed(0, last, now)).toBe(true);
    });

    it('非法时间戳视为无冷却记录 → 允许', () => {
        expect(isAutoNotesAllowed(0, 'not-a-date', now)).toBe(true);
    });
});

describe('countToolErrors / trimLogsForDistill', () => {
    it('统计含错误标记的日志行；"0 error" 不计', () => {
        const logs = ['ESLint: 0 error, 2 warning', 'Bash failed: exit code 1', '工具执行失败', 'read file ok'];
        expect(countToolErrors(logs)).toBe(2);
    });

    it('短日志原样返回；长日志保留头尾并标注省略', () => {
        expect(trimLogsForDistill(['a', 'b'], 100)).toBe('a\nb');
        const long = Array.from({length: 200}, (_, i) => `line ${i} ${'x'.repeat(50)}`);
        const out = trimLogsForDistill(long, 1000);
        expect(out.length).toBeLessThan(1200);
        expect(out).toContain('中间省略');
        expect(out.startsWith('line 0')).toBe(true);
        expect(out.trimEnd().endsWith('line 199 ' + 'x'.repeat(50))).toBe(true);
    });

    it('终态提升的 assistant 标记行与前一行 output 重复 → 去掉（答案不双份进 prompt）', () => {
        const out = trimLogsForDistill(['分析', '已修复并编译通过', JSON.stringify({type: 'assistant', content: '已修复并编译通过'})]);
        expect(out).toBe('分析\n已修复并编译通过');
        // 内容不同（答复走 thinking 通道）则保留
        expect(trimLogsForDistill(['中间', JSON.stringify({type: 'assistant', content: '总结'})])).toBe('中间\n{"type":"assistant","content":"总结"}');
    });
});

describe('buildDistillPrompt', () => {
    it('包含契约说明、任务、结果与日志', () => {
        const p = buildDistillPrompt({executionId: 'e', status: 'failed', taskTitle: '修复登录 bug', logs: 'log line', toolErrorCount: 1});
        expect(p).toContain('"memories"');
        expect(p).toContain('修复登录 bug');
        expect(p).toContain('结果：失败');
        expect(p).toContain('log line');
        expect(p).toContain('不要代码块围栏');
    });
});
