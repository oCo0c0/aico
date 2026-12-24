/**
 * @module transcript
 * @description 执行日志 → 纯文本会话（跨会话/跨引擎延续上下文的材料）。
 *
 * 为什么需要它：会话实体由各引擎自己托管（claude 的项目目录、pi 的会话文件、
 * codex 的 thread），换个引擎就无法直接续接。此时用应用自己保存的对话日志
 * 生成摘要交给新引擎，能让工作上下文延续下去，而不是「从头再来」。
 */

/** 默认保留的最大字符数（超出只保留最近的片段） */
export const DEFAULT_TRANSCRIPT_CHARS = 40_000;

/**
 * 执行日志 → 纯文本会话。
 * 输出/助手文本保留，thinking 与工具结果正文剔除（体积大且非结论），
 * 只保留工具调用名；最后按上限截取最近的片段。
 *
 * @param logs - 执行日志行（结构化 JSON 行或纯文本）
 * @param maxChars - 保留的最大字符数（默认 40k，/compact 的摘要材料用；注入 prompt 时宜更小）
 */
export function buildTranscript(logs: string[], maxChars: number = DEFAULT_TRANSCRIPT_CHARS): string {
    const lines: string[] = [];
    for (const log of logs) {
        let text = log;
        let parsedType: string | undefined;
        try {
            const parsed = JSON.parse(log) as {type?: string; content?: string; toolName?: string};
            parsedType = parsed.type;
            // 内容空白的结构化行整行跳过（否则产出「用户：」「助手：」空骨架行，
            // 拼接 trim 只能去掉空白，去不掉前缀标签）
            const contentBlank = typeof parsed.content !== 'string' || parsed.content.trim() === '';
            switch (parsed.type) {
                case 'user':
                    text = contentBlank ? '' : `用户：${parsed.content}`;
                    break;
                case 'tool_use':
                    text = `（工具调用：${parsed.toolName ?? 'Tool'}）`;
                    break;
                case 'tool_result':
                case 'thinking':
                    text = '';
                    break;
                case 'output':
                case 'info':
                case 'system':
                    text = contentBlank ? '' : `助手：${parsed.content}`;
                    break;
                default:
                    text = !contentBlank ? `助手：${parsed.content}` : '';
            }
        } catch {
            // 纯文本行：空白行跳过（同结构化行的空白处理）
            text = log.trim() ? `助手：${log}` : '';
        }
        const line = text.trim();
        // 终态提升的 assistant 行是对紧邻其前正文 output 的重复标记（最终答复的显式形态）：
        // 回喂模型时只保留一份，不双份挤占尾部预算
        if (line && parsedType === 'assistant' && lines[lines.length - 1] === line) continue;
        if (line) lines.push(line);
    }
    const joined = lines.join('\n\n');
    return joined.length > maxChars
        ? `…（更早内容已省略）\n\n${joined.slice(-maxChars)}`
        : joined;
}
