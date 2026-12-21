/**
 * WebSocket 服务模块
 *
 * 提供基于 ws 库的 WebSocket 服务，用于服务端向客户端推送实时消息。
 * WebSocket 端点路径：/ws
 *
 * 功能：
 * - 客户端连接管理与消息解析
 * - 广播消息至所有已连接客户端
 * - 向指定客户端发送消息
 */

import {WebSocketServer, WebSocket} from 'ws';
import http from 'http';
import crypto from 'crypto';
import {eventBus} from './event-bus.js';

/** WebSocket 消息格式 */
export interface WSMessage {
    /** 消息类型标识 */
    type: string;
    /** 消息数据负载 */
    data?: unknown;
    /** 附加字段（支持任意扩展属性） */
    [key: string]: unknown;
}

/** WebSocket 服务器实例（模块级单例） */
let wss: WebSocketServer | null = null;
/** 心跳定时器（模块级，随 setupWebSocket 启动） */
let heartbeatTimer: NodeJS.Timeout | null = null;
/** 心跳间隔：每 30s ping 一次，两轮无 pong 视为死连接 */
const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * 初始化 WebSocket 服务
 *
 * 以 noServer 模式创建 WebSocketServer，在 http.Server 的 upgrade 事件中显式校验：
 * 1. 路径必须为 /ws；
 * 2. Origin 白名单（防跨站 WebSocket 劫持 CSWSH：恶意网页连本地 ws 窃听广播）；
 * 3. apiKey（补齐 Express 中间件无法拦截 WS upgrade 的缺口；常量时间比较防时序攻击）。
 * 校验通过才 handleUpgrade。自动处理连接、消息解析、错误与死连接回收（心跳）。
 *
 * @param server - HTTP 服务器实例
 * @param security - 握手安全选项（Origin 校验函数 + apiKey）
 * @returns 初始化后的 WebSocketServer 实例
 */

/** WebSocket 握手安全选项 */
export interface WebSocketSecurityOptions {
    /** 配置了 config.auth.apiKey 时，握手必须携带 x-api-key 头或 ?apiKey= 查询参数 */
    apiKey?: string;
    /**
     * Origin 白名单校验函数（返回 false 时拒绝握手）
     * @param origin - 握手的 Origin 头（非浏览器客户端可能缺失）
     * @param host - 握手的 Host 头（供调用方做同源判定：同源请求应直接放行）
     */
    isAllowedOrigin?: (origin: string | undefined, host: string | undefined) => boolean;
}

/** 常量时间字符串比较（防 API Key 时序攻击） */
function timingSafeEqualStr(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf-8');
    const bufB = Buffer.from(b, 'utf-8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/** 拒绝握手：写一行 HTTP 错误响应后关闭 socket */
function rejectUpgrade(socket: import('stream').Duplex, statusLine: string): void {
    try {
        socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
    } catch { /* socket 可能已关闭 */ }
    socket.destroy();
}

export function setupWebSocket(server: http.Server, security?: WebSocketSecurityOptions): WebSocketServer {
    wss = new WebSocketServer({noServer: true});

    server.on('upgrade', (req, socket, head) => {
        let pathname: string;
        try {
            pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        } catch {
            socket.destroy();
            return;
        }
        if (pathname !== '/ws') {
            // 非 /ws 的 upgrade：本模块不处理。注意必须自己销毁 socket——注册了 upgrade
            // 监听者后 http.Server 不再走「无监听则自动销毁」的默认路径，不销毁会悬挂连接
            socket.destroy();
            return;
        }

        // 1. Origin 校验（防跨站 WebSocket 劫持 CSWSH）
        if (security?.isAllowedOrigin && !security.isAllowedOrigin(req.headers.origin, req.headers.host)) {
            rejectUpgrade(socket, '403 Forbidden');
            return;
        }

        // 2. API Key 鉴权（补齐 Express 中间件无法拦截 WS upgrade 的漏洞）
        if (security?.apiKey) {
            let apiKey = '';
            try {
                apiKey = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('apiKey') ?? '';
            } catch { /* 上面已校验过 URL 合法性 */ }
            const headerKey = req.headers['x-api-key'];
            const provided = (typeof headerKey === 'string' ? headerKey : undefined) ?? apiKey;
            if (!provided || !timingSafeEqualStr(provided, security.apiKey)) {
                rejectUpgrade(socket, '401 Unauthorized');
                return;
            }
        }

        wss!.handleUpgrade(req, socket, head, (ws) => {
            wss!.emit('connection', ws, req);
        });
    });

    wss.on('connection', (ws) => {
        (ws as WebSocket & {isAlive?: boolean}).isAlive = true;
        ws.on('pong', () => {
            (ws as WebSocket & {isAlive?: boolean}).isAlive = true;
        });

        ws.on('message', (raw) => {
            try {
                const msg = JSON.parse(raw.toString()) as WSMessage;
                handleMessage(ws, msg);
            } catch {
                ws.send(JSON.stringify({type: 'error', data: {message: 'Invalid message format'}}));
            }
        });

        ws.on('error', () => {
            // 静默处理连接错误
        });
    });

    // 心跳回收：客户端异常断网（拔线/休眠）时 TCP 不会立即感知，
    // dead connection 会永远留在 wss.clients 里持续吃 send 预算。
    // 每 30s ping 一轮，上一轮的 pong 没回来（isAlive=false）即判定死连接终止。
    heartbeatTimer = setInterval(() => {
        if (!wss) return;
        wss.clients.forEach((client) => {
            const ws = client as WebSocket & {isAlive?: boolean};
            if (ws.isAlive === false) {
                ws.terminate();
                return;
            }
            ws.isAlive = false;
            ws.ping();
        });
    }, HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();

    return wss;
}

/**
 * 处理接收到的 WebSocket 消息
 *
 * @param _ws
 * @param _msg - 解析后的消息对象（预留扩展）
 */
function handleMessage(_ws: WebSocket, _msg: WSMessage): void {
    // 消息处理将在后续功能迭代中实现
}

/**
 * 广播消息至所有已连接客户端
 *
 * 仅向处于 OPEN 状态的客户端发送。
 *
 * @param message - 要广播的消息对象
 */
export function broadcast(message: WSMessage): void {
    if (!wss) return;
    // 服务端事件总线分发：订阅服务先处理，异常不阻断 WebSocket 推送
    eventBus.dispatch(message);
    const payload = JSON.stringify(message);
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
            // send 回调捕获发送失败（检查与发送之间连接可能刚好断掉），失败即终止连接
            client.send(payload, (err) => {
                if (err) client.terminate();
            });
        }
    });
}

/**
 * 向指定客户端发送消息
 *
 * @param ws - 目标客户端连接
 * @param message - 要发送的消息对象
 */
export function sendTo(ws: WebSocket, message: WSMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
    }
}
