/**
 * @module log-turns
 * @description 对话型日志流（Agent 执行）的轮次分段：把渲染段组织成
 *   「用户消息 → 执行过程（可整体折叠） → 最终答复」的轮次块。
 *
 * 为什么需要：LogViewer 原有的「连续 output 每 15 条一组、只展开最新一组」是给计划/执行页的
 * 连续长文本流设计的。Agent 执行里正文输出与工具行交错，每条输出都被工具行隔成独立组，
 * 一条真实执行能产生 84 个单条输出组——重新打开时 83 组收起，只剩末尾一句中间叙述，
 * 看起来就是「输出没了」。按轮次组织后，一轮内的全部过程（输出/工具/思考）收进**一个**
 * 可整体折叠的块，答复始终露在末尾作为总结（对齐 Claude Code 等 Agent 的消息流形态）。
 *
 * 纯函数、无 React 依赖，便于单测；LogViewer 只负责渲染。
 */

import type {LogMessageData} from '../components/LogMessage';

/** 渲染段（与 LogViewer 内部分段同构）：单条消息 ｜ 连续输出组 */
export type LogSegment =
    | { type: 'single'; message: LogMessageData; index: number }
    | { type: 'outputGroup'; messages: LogMessageData[]; start: number };

/** 一个对话轮次 */
export interface TurnBlock {
    /** 轮次 key：用户消息在 messages 中的下标；开头无用户消息的轮次为 -1 */
    key: number;
    /** 用户消息段（开头轮次可能没有） */
    user?: Extract<LogSegment, { type: 'single' }>;
    /** 执行过程：答复之前的所有段（整体折叠；展开时内部不再分组收起） */
    process: LogSegment[];
    /** 最终答复（本轮最后一个 assistant 消息）；缺省 = 仍在进行或模型未给总结 */
    answer?: LogMessageData;
    /** 答复之后的段（错误/警告等，始终可见） */
    tail: LogSegment[];
}

/** 过程块头部统计 */
export interface ProcessStats {
    /** 工具调用行数 */
    tools: number;
    /** 正文输出条数 */
    outputs: number;
    /** 思考行数 */
    thinking: number;
}

/**
 * 是否为对话型日志流：含用户消息或最终答复。
 * 计划/执行页的日志不含这两类，应走 LogViewer 原有的平铺渲染。
 */
export function isConversational(segments: LogSegment[]): boolean {
    return segments.some(s => s.type === 'single' && (s.message.kind === 'user' || s.message.kind === 'assistant'));
}

/**
 * 渲染段 → 轮次块。每条用户消息开启新一轮；轮内最后一个 assistant 为答复，
 * 其前为过程、其后为尾部。
 */
export function buildTurnBlocks(segments: LogSegment[]): TurnBlock[] {
    const turns: TurnBlock[] = [];
    let current: TurnBlock = {key: -1, process: [], tail: []};

    for (const seg of segments) {
        if (seg.type === 'single' && seg.message.kind === 'user') {
            if (current.user || current.process.length > 0) turns.push(splitAnswer(current));
            current = {key: seg.index, user: seg, process: [], tail: []};
            continue;
        }
        current.process.push(seg);
    }
    if (current.user || current.process.length > 0) turns.push(splitAnswer(current));
    return turns;
}

/** 把轮内最后一个 assistant 提为答复，切分过程/尾部 */
function splitAnswer(turn: TurnBlock): TurnBlock {
    let answerAt = -1;
    turn.process.forEach((s, i) => {
        if (s.type === 'single' && s.message.kind === 'assistant') answerAt = i;
    });
    if (answerAt === -1) return turn;
    const answerSeg = turn.process[answerAt] as Extract<LogSegment, {type: 'single'}>;
    return {
        ...turn,
        answer: answerSeg.message,
        process: turn.process.slice(0, answerAt),
        tail: turn.process.slice(answerAt + 1),
    };
}

/** 过程块头部统计 */
export function summarizeProcess(process: LogSegment[]): ProcessStats {
    let tools = 0;
    let outputs = 0;
    let thinking = 0;
    for (const s of process) {
        if (s.type === 'outputGroup') outputs += s.messages.length;
        else if (s.message.kind === 'tool') tools++;
        else if (s.message.kind === 'thinking') thinking++;
    }
    return {tools, outputs, thinking};
}
