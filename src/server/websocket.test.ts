/**
 * @file websocket 握手鉴权单元测试
 * @description 真实 http.Server + ws 客户端（随机端口），验证 WS upgrade 不经 Express 中间件时
 *              仍受 Origin 白名单与 apiKey 保护：CSWSH 恶意来源拒绝、缺/错 key 拒绝、
 *              合法握手通过并收到广播，非 /ws 路径的 upgrade 不被误杀。
 */

import {describe, it, expect, afterEach} from 'vitest';
import http from 'http';
import {WebSocket as WsClient} from 'ws';
import {setupWebSocket, broadcast, type WebSocketSecurityOptions} from './websocket.js';

/** 起一个测试服务器并挂 WS，返回端口与关闭函数 */
function startServer(security?: WebSocketSecurityOptions): Promise<{port: number; close: () => Promise<void>}> {
    const server = http.createServer((req, res) => res.end('ok'));
    setupWebSocket(server, security);
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address() as import('net').AddressInfo;
            resolve({
                port: addr.port,
                close: () => new Promise<void>((r) => server.close(() => r())),
            });
        });
    });
}

/** 本用例创建的所有 ws 客户端（afterEach 强制终止，避免残留连接卡住 server.close） */
const clients: WsClient[] = [];

/** 尝试建立 WS 连接，返回 'open' | 'error:<code>' */
function tryConnect(port: number, opts: {origin?: string; path?: string; headers?: Record<string, string>}): Promise<string> {
    return new Promise((resolve) => {
        const ws = new WsClient(`ws://127.0.0.1:${port}${opts.path ?? '/ws'}`, {
            origin: opts.origin,
            headers: opts.headers,
            handshakeTimeout: 3000,
        });
        clients.push(ws);
        ws.on('open', () => {
            resolve('open');
            ws.close();
        });
        ws.on('unexpected-response', (_req, res) => {
            resolve(`error:${res.statusCode}`);
            ws.terminate();
        });
        ws.on('error', (err) => {
            resolve(`error:${(err as NodeJS.ErrnoException).code ?? 'unknown'}`);
        });
    });
}

/**
 * 测试用 Origin 校验（与 index.ts 同款语义）：同源放行 → 无 Origin 放行 → loopback 白名单
 */
const LOOPBACK_ONLY: WebSocketSecurityOptions['isAllowedOrigin'] = (origin, host) => {
    if (!origin) return true;
    try {
        if (host && new URL(origin).host === host.toLowerCase()) return true;
    } catch { /* fall through */ }
    return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
};

describe('WebSocket 握手鉴权', () => {
    let closer: (() => Promise<void>) | undefined;
    afterEach(async () => {
        for (const c of clients) {
            try { c.terminate(); } catch { /* 已关闭 */ }
        }
        clients.length = 0;
        if (closer) await closer();
        closer = undefined;
    });

    it('无 Origin（Electron/CLI/非浏览器客户端）→ 放行', async () => {
        const {port, close} = await startServer({isAllowedOrigin: LOOPBACK_ONLY});
        closer = close;
        expect(await tryConnect(port, {})).toBe('open');
    });

    it('loopback Origin（SPA 同源/Vite 代理）→ 放行，且能收到广播', async () => {
        const {port, close} = await startServer({isAllowedOrigin: LOOPBACK_ONLY});
        closer = close;
        expect(await tryConnect(port, {origin: 'http://localhost:5173'})).toBe('open');

        // 收广播：连一个、等 open、发广播、收消息、关闭（避免残留连接卡住 server.close）
        const ws = new WsClient(`ws://127.0.0.1:${port}/ws`);
        clients.push(ws);
        const msg = await new Promise<unknown>((resolve, reject) => {
            ws.on('open', () => setTimeout(() => broadcast({type: 'test:ping', data: {hello: 'world'}}), 30));
            ws.on('message', (raw) => resolve(JSON.parse(raw.toString())));
            ws.on('error', reject);
        });
        ws.close();
        expect(msg).toEqual({type: 'test:ping', data: {hello: 'world'}});
    });

    it('跨站 Origin（CSWSH：恶意网页）→ 403 拒绝', async () => {
        const {port, close} = await startServer({isAllowedOrigin: LOOPBACK_ONLY});
        closer = close;
        expect(await tryConnect(port, {origin: 'https://evil.example.com'})).toBe('error:403');
    });

    it('同源放行：0.0.0.0 监听时从局域网 IP / 自定义 hosts 访问 SPA（非 loopback 但 Origin.host == Host）→ 放行', async () => {
        const {port, close} = await startServer({isAllowedOrigin: LOOPBACK_ONLY});
        closer = close;
        // 模拟从 http://aico.local:port 访问：Host 与 Origin 同源，不在 loopback 白名单
        expect(await tryConnect(port, {origin: `http://aico.local:${port}`, headers: {host: `aico.local:${port}`}})).toBe('open');
        expect(await tryConnect(port, {origin: `http://192.168.1.5:${port}`, headers: {host: `192.168.1.5:${port}`}})).toBe('open');
        // 对照：同 Host 但跨站 Origin 仍拒绝（同源判定不会放过 CSWSH）
        expect(await tryConnect(port, {origin: 'https://evil.example', headers: {host: `aico.local:${port}`}})).toBe('error:403');
    });

    it('配置 apiKey：缺失 / 错误 → 401；正确（x-api-key 头或 ?apiKey=）→ 放行', async () => {
        const {port, close} = await startServer({apiKey: 's3cret-key'});
        closer = close;
        expect(await tryConnect(port, {})).toBe('error:401');
        expect(await tryConnect(port, {headers: {'x-api-key': 'wrong'}})).toBe('error:401');
        expect(await tryConnect(port, {headers: {'x-api-key': 's3cret-key'}})).toBe('open');
        expect(await tryConnect(port, {path: '/ws?apiKey=s3cret-key'})).toBe('open');
    });

    it('未配置 apiKey 且未提供 Origin 校验 → 行为与原先一致（开放）', async () => {
        const {port, close} = await startServer();
        closer = close;
        expect(await tryConnect(port, {})).toBe('open');
        expect(await tryConnect(port, {origin: 'https://anything.example'})).toBe('open');
    });

    it('Origin 与 apiKey 双重校验：Origin 通过但 key 错仍拒绝', async () => {
        const {port, close} = await startServer({apiKey: 'k', isAllowedOrigin: LOOPBACK_ONLY});
        closer = close;
        expect(await tryConnect(port, {origin: 'http://127.0.0.1:3000', headers: {'x-api-key': 'nope'}})).toBe('error:401');
        expect(await tryConnect(port, {origin: 'https://evil.example', headers: {'x-api-key': 'k'}})).toBe('error:403');
    });

    it('非 /ws 路径的 upgrade：本模块不处理并销毁 socket（不返回 401/403，不悬挂连接）', async () => {
        const {port, close} = await startServer({isAllowedOrigin: LOOPBACK_ONLY});
        closer = close;
        // socket 被销毁 → 客户端拿到 ECONNRESET/EPIPE 之类传输层错误，而非 HTTP 状态码
        const result = await tryConnect(port, {path: '/hmr', origin: 'https://evil.example'});
        expect(result.startsWith('error:')).toBe(true);
        expect(result).not.toBe('error:403');
        expect(result).not.toBe('error:401');
    });
});
