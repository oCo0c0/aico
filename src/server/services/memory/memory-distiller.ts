/**
 * @module memory-distiller
 * @description 执行终态 → 情景记忆的提炼层（纯函数，无 IO；LLM 调用与落盘由 MemoryService 编排）。
 *
 * 目标：把一次 Agent 执行的日志素材交给轻量模型，提炼 0~2 条「下次值得记住」的情景记忆
 * （踩坑记录 / 构建部署暗坑 / 用户纠正过的偏好），而不是把失败原文直存进记忆库。
 *
 * 三道闸门（任一不过则不落盘）：
 * - 信号闸门：日志里必须真的有「可学的东西」（失败、反复出错的工具、用户纠正）
 * - 去重闸门：候选条目与同工作区既有记忆语义指纹相同 → 跳过（同一错误反复执行不反复入库）
 * - 限流闸门：同工作区 auto 记忆条数封顶 + 冷却期（防止一次长任务把记忆库刷满）
 */

/** 模型输出的单条候选记忆 */
export interface DistilledMemory {
    /** 记忆正文（一句话，含可操作的结论） */
    content: string;
    /** 标签（用于召回评分加权） */
    tags: string[];
    /** 置信度 0~1：模型自评，低于阈值的条目丢弃 */
    confidence: number;
}

/** 提炼素材（由调用方从执行记录裁剪后传入） */
export interface DistillInput {
    executionId: string;
    status: 'completed' | 'failed' | 'aborted';
    /** 任务描述（用户原始需求标题/首句） */
    taskTitle: string;
    /** 裁剪后的日志文本 */
    logs: string;
    /** 工具出错次数（由调用方从日志统计） */
    toolErrorCount: number;
}

/** 提炼结果统计（供调用方决定是否落盘与记录日志） */
export interface DistillStats {
    /** 模型返回的候选条数 */
    candidates: number;
    /** 去重后真正落盘的条数 */
    saved: number;
    /** 被去重丢弃的条数 */
    deduped: number;
}

/** 置信度阈值：低于此值的候选条目丢弃 */
export const MIN_CONFIDENCE = 0.6;
/** 单次执行最多落盘条数 */
export const MAX_MEMORIES_PER_RUN = 2;
/** 同工作区 auto 记忆条数上限（含全局 auto 记忆） */
export const MAX_AUTO_NOTES_PER_WORKSPACE = 50;
/** 两次 auto 落盘之间的最小间隔（毫秒） */
export const AUTO_NOTES_COOLDOWN_MS = 2 * 60_000;
/** 单条记忆正文长度上限 */
export const MAX_CONTENT_LENGTH = 300;
/** 素材日志裁剪长度上限（控制 light 调用的输入 token） */
export const MAX_LOG_CHARS = 6000;

/** 中文分词辅助：CJK 字符 */
const CJK_CHAR = /[\u4e00-\u9fff]/;
/** 英文无区分度虚词（指纹计算时剔除） */
const STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'not',
    'are', 'was', 'but', 'can', 'will', 'you', 'your', 'when', 'then',
]);

/**
 * 计算记忆正文的语义指纹（去重用）。
 * 归一化：小写 + 去除路径/版本号/数字等易变细节；切成统一的单元序列
 * （CJK 按单字、英文/数字标识符按词），**保留顺序**做相邻单元 bigram 后哈希——
 * 措辞不同但语义相同的句子（增删虚词、换路径写法）落到同一指纹；
 * 而「A 必须用 X 不能用 Y」与「A 必须用 Y 不能用 X」这类结论相反的句子
 * 因为顺序不同指纹不同（纯集合会误判为重复）。
 */
export function memoryFingerprint(content: string): string {
    const normalized = content
        .toLowerCase()
        .replace(/[a-z]:\\[^\s]+/gi, ' ')   // Windows 路径
        .replace(/\/[^\s/]+/g, ' ')         // POSIX 路径片段
        .replace(/\b\d+(\.\d+)*\b/g, ' ');  // 版本号/数字

    // 统一单元序列：CJK 单字与英文词交替，保留出现顺序
    const units: string[] = [];
    for (const tok of normalized.split(/[^\p{L}\p{N}_]+/u)) {
        if (!tok) continue;
        if (CJK_CHAR.test(tok[0])) {
            for (const ch of tok) units.push(ch);
        } else if (tok.length >= 3 && !STOPWORDS.has(tok)) {
            units.push(tok);
        }
    }
    if (units.length === 0) return '';
    const tokens = units
        .map((u, i) => (i === 0 ? u : `${units[i - 1]}>${u}`))
        .join('|');
    return fnv1a(tokens);
}

/** FNV-1a 32 位（无需 crypto，纯函数便于测试） */
function fnv1a(s: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

/**
 * 信号闸门：这次执行是否值得花一次 light 调用去提炼。
 * 纯成功且没有工具反复出错、日志很短的执行没有可学的东西，直接跳过。
 */
export function shouldDistill(input: DistillInput): boolean {
    // 失败/中止：一定有教训
    if (input.status !== 'completed') return input.logs.trim().length > 0;
    // 成功但工具反复出错（≥3 次）：过程有坑，值得记录
    if (input.toolErrorCount >= 3) return true;
    // 成功且日志里出现用户纠正信号
    if (/不对|不是这个|重新|别这样|不要|错了|stop|wrong|instead/i.test(input.logs)) return true;
    return false;
}

/**
 * 解析模型输出为候选记忆列表（契约：JSON 数组或 {memories: [...]}）。
 * 宽容解析：剥代码块围栏、取第一个平衡的 JSON 数组/对象；逐条校验字段。
 */
export function parseDistilledMemories(raw: string): DistilledMemory[] {
    const text = raw.trim();
    if (!text) return [];
    let candidates: unknown[] | null = null;
    // 依次尝试候选片段，首个能解析出条目列表的即为结果（避免全文与平衡片段重复累加）
    for (const candidate of extractJsonCandidates(text)) {
        try {
            const parsed = JSON.parse(candidate);
            const list = Array.isArray(parsed)
                ? parsed
                : (parsed && typeof parsed === 'object' && Array.isArray((parsed as {memories?: unknown}).memories)
                    ? (parsed as {memories: unknown[]}).memories
                    : null);
            if (list) {
                candidates = list;
                break;
            }
        } catch { /* 尝试下一个候选 */ }
    }
    if (!candidates) return [];
    return candidates
        .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
        .map(normalizeMemory)
        .filter((m): m is DistilledMemory => m !== null)
        .slice(0, MAX_MEMORIES_PER_RUN);
}

/** 候选 JSON 片段：剥围栏后的全文、以及首个 '[' / '{' 起的平衡片段 */
function extractJsonCandidates(text: string): string[] {
    const unfenced = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const out = [unfenced];
    for (const open of ['[', '{']) {
        const start = unfenced.indexOf(open);
        if (start > 0) {
            const close = open === '[' ? ']' : '}';
            const end = unfenced.lastIndexOf(close);
            if (end > start) out.push(unfenced.slice(start, end + 1));
        }
    }
    return out;
}

/** 单条候选归一化：字段校验 + 置信度阈值 + 长度截断；不合规返回 null */
function normalizeMemory(c: Record<string, unknown>): DistilledMemory | null {
    const content = typeof c.content === 'string' ? c.content.trim() : '';
    if (content.length < 8) return null; // 过短的没有信息量
    const confidenceRaw = typeof c.confidence === 'number' ? c.confidence : Number(c.confidence);
    const confidence = Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(1, confidenceRaw)) : 0;
    if (confidence < MIN_CONFIDENCE) return null;
    const tags = Array.isArray(c.tags)
        ? c.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim().toLowerCase()).slice(0, 5)
        : [];
    return {content: content.slice(0, MAX_CONTENT_LENGTH), tags, confidence};
}

/**
 * 去重闸门：过滤掉与既有指纹重复、或本次批次内自重复的候选。
 * @param memories - 已归一化的候选
 * @param existingFingerprints - 同工作区既有记忆的指纹集合
 * @returns 过滤后的候选 + 被去重丢弃的条数
 */
export function dedupeMemories(
    memories: DistilledMemory[],
    existingFingerprints: Set<string>,
): { kept: DistilledMemory[]; deduped: number } {
    const seen = new Set<string>();
    const kept: DistilledMemory[] = [];
    let deduped = 0;
    for (const m of memories) {
        const fp = memoryFingerprint(m.content);
        if (!fp || existingFingerprints.has(fp) || seen.has(fp)) {
            deduped++;
            continue;
        }
        seen.add(fp);
        kept.push(m);
    }
    return {kept, deduped};
}

/**
 * 限流闸门：同工作区 auto 记忆条数封顶 + 冷却期。
 * @param autoCount - 当前同工作区（含全局）auto 记忆条数
 * @param lastAutoAt - 最近一次 auto 落盘时间（ISO），无则 undefined
 * @param now - 当前时间戳（毫秒）
 */
export function isAutoNotesAllowed(autoCount: number, lastAutoAt: string | undefined, now: number): boolean {
    if (autoCount >= MAX_AUTO_NOTES_PER_WORKSPACE) return false;
    if (!lastAutoAt) return true;
    const last = Date.parse(lastAutoAt);
    if (!Number.isFinite(last)) return true;
    return now - last >= AUTO_NOTES_COOLDOWN_MS;
}

/**
 * 从执行日志统计工具出错次数（与引擎无关的保守启发式：匹配常见错误标记行）。
 * 日志行是各引擎 output 事件的文本投影，这里只做计数不解析结构。
 */
export function countToolErrors(logs: string[]): number {
    let count = 0;
    for (const line of logs) {
        if (/error|failed|失败|异常|isError|exit code [1-9]/i.test(line) && !/0 error/.test(line)) {
            count++;
        }
    }
    return count;
}

/**
 * 裁剪日志素材：优先保留尾部（结论与最终错误在尾部），超长时头部只留摘要行。
 * 控制单次 light 调用的输入体积，避免记忆提炼本身变成成本大头。
 * 终态提升的 {type:'assistant'} 行是对紧邻其前正文 output 的重复标记，先去掉（尾部加权下
 * 重复会把答案双份塞进 prompt）。
 */
export function trimLogsForDistill(logs: string[], maxChars = MAX_LOG_CHARS): string {
    const joined = dropAssistantEcho(logs).join('\n');
    if (joined.length <= maxChars) return joined;
    const tail = joined.slice(-Math.floor(maxChars * 0.8));
    const head = joined.slice(0, Math.floor(maxChars * 0.2));
    return `${head}\n…（中间省略 ${joined.length - head.length - tail.length} 字符）…\n${tail}`;
}

/** 去掉与紧邻前一行内容相同的 assistant 标记行（服务端终态提升的答复是对最后一条 output 的重复） */
function dropAssistantEcho(logs: string[]): string[] {
    return logs.filter((line, i) => {
        if (i === 0) return true;
        try {
            const parsed = JSON.parse(line) as {type?: string; content?: unknown};
            if (parsed?.type === 'assistant' && typeof parsed.content === 'string') {
                return parsed.content.trim() !== logs[i - 1].trim();
            }
        } catch { /* 非 JSON 行原样保留 */ }
        return true;
    });
}

/**
 * 构建提炼 prompt（JSON 契约）。要求模型只输出真正可复用的结论，无则返回空数组。
 */
export function buildDistillPrompt(input: DistillInput): string {
    const statusLabel = input.status === 'completed' ? '成功' : input.status === 'aborted' ? '被中止' : '失败';
    return [
        '你是软件工程 Agent 的记忆提炼器。下面是一次 Agent 任务的执行记录，请提炼出「下次做类似任务时值得提前知道」的情景记忆。',
        '',
        '只记录满足以下任一条件的结论：',
        '1. 踩坑记录：某个操作/命令/依赖在这个项目里会失败，以及正确的做法是什么；',
        '2. 项目暗坑：构建、部署、测试、环境配置上非显而易见的约束；',
        '3. 用户纠正：用户在过程中明确纠正过的做法或偏好。',
        '',
        '严格要求：',
        '- 没有值得记录的就返回空数组 []，不要硬凑；',
        '- 每条是一句完整、可独立理解、可操作的陈述（含项目/工具名），不要写「执行失败」这种无信息量的话；',
        '- 不要包含临时性信息（具体时间戳、这次执行的 id、绝对路径、版本号以外的随机数）；',
        '- 最多 2 条；confidence 为你对「这条结论下次仍然成立」的把握（0~1）。',
        '',
        '输出格式（只输出 JSON，不要代码块围栏，不要解释）：',
        '{"memories":[{"content":"...","tags":["坑-构建"],"confidence":0.85}]}',
        '',
        `任务：${input.taskTitle.slice(0, 300)}`,
        `结果：${statusLabel}`,
        `工具出错次数：${input.toolErrorCount}`,
        '',
        '执行记录：',
        input.logs,
    ].join('\n');
}
