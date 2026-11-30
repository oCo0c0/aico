/**
 * @file retry-policy.mjs
 * @description Claude bridge 的错误分类与重试判定（纯函数，无副作用，可单测）
 *
 * 从 claude-bridge.mjs 抽出：bridge 顶层会 createInterface(process.stdin)，
 * 直接 import 到测试里会挂住 stdin；纯策略放这里单独验证。
 */

/** 限流（429/529 / overloaded）——服务端明确要求退避 */
export const isOverloaded = (msg) => /529|429|overloaded|访问量过大|使用上限|rate.?limit|too many requests/i.test(msg || '');

/**
 * 瞬时网络/传输类错误：连接被对端掀断、超时、代理断开、流中途结束等。
 *
 * 与 pi 的 RETRYABLE_PROVIDER_ERROR_PATTERN 对齐（pi 侧同样把这些归为可重试）。
 * 此前 bridge 只重试 429/529 限流，SDK 层漏出的网络抖动（长上下文 → 单次响应久 →
 * 中间层 idle 超时掀连接的概率越高）一律直接失败，用户只能手动「再发一条」。
 *
 * 注意：上下文过长 / 鉴权 / 预算类错误**不**在此列 —— 重试无意义，必须用户动作。
 * @param {string} msg
 * @returns {boolean}
 */
export function isTransientNetworkError(msg) {
    return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|fetch failed|socket hang up|\bterminated\b|other side closed|connection (error|closed|lost|refused)|network error|stream ended|ended without|unexpected end of|timeout|timed out|upstream connect|reset before headers|http2 request did not get a response/i.test(msg || '');
}

/** 是否值得重试：限流 或 瞬时网络错误 */
export const isRetryableError = (msg) => isOverloaded(msg) || isTransientNetworkError(msg);

/**
 * Claude 模型上下文窗口（按模型名识别）。
 *
 * Claude Code 自身的自动压缩以模型真实窗口为分母；SDK 的 assistant.usage 只给已用 token，
 * 窗口大小需按模型名推断。全系列标准 200K，`[1m]` 后缀（长上下文 beta）为 1M。
 * 未知模型返回 0（前端回落到估算模式）。
 * @param {string} model
 * @returns {number}
 */
export function claudeContextWindow(model) {
    const m = String(model || '').toLowerCase();
    if (!m) return 0;
    if (m.includes('[1m]') || m.includes('-1m')) return 1_000_000;
    if (/claude|sonnet|opus|haiku/.test(m)) return 200_000;
    return 0;
}

/**
 * 把 SDK 的 result 错误分类成人话。
 *
 * SDK 的 TerminalReason 明确区分「步数上限」与「上下文超长」：
 *   max_turns / budget_exhausted / prompt_too_long / blocking_limit …
 * `subtype` 则是 error_max_turns / error_max_budget_usd / error_during_execution 等。
 * 此前一律拼成 `SDK error: <subtype> | no detail`，用户完全无法据此行动。
 *
 * @param {object} msg - SDK 的 result 消息
 * @returns {{kind: 'max_turns'|'prompt_too_long'|'budget'|'other', message: string}}
 */
export function classifyResultError(msg) {
    const subtype = msg.subtype || '';
    const terminal = msg.terminal_reason || '';
    if (subtype === 'error_max_turns' || terminal === 'max_turns') {
        return {kind: 'max_turns', message: `已达单轮步数上限（${msg.num_turns ?? '?'} 轮）`};
    }
    if (terminal === 'prompt_too_long' || terminal === 'blocking_limit') {
        return {
            kind: 'prompt_too_long',
            message: '上下文过长（prompt too long）：可用 /compact 压缩后再继续，或新建会话',
        };
    }
    if (subtype === 'error_max_budget_usd' || terminal === 'budget_exhausted') {
        return {kind: 'budget', message: '已达本轮预算上限（max budget usd）'};
    }
    if (typeof msg.result === 'string' && msg.result.trim()) {
        return {kind: 'other', message: msg.result};
    }
    const detail = msg.result == null ? 'no detail' : JSON.stringify(msg.result);
    const suffix = terminal ? `（${terminal}）` : '';
    return {kind: 'other', message: `SDK error: ${subtype || 'unknown'}${suffix} | ${detail}`};
}
