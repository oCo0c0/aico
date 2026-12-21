/**
 * @file csrf-guard 中间件单元测试
 * @description 覆盖 shouldRejectCsrf 纯函数判定矩阵 + Express 集成（真实 app + supertest 风格 fetch）：
 *              写请求缺头 403、带头放行、安全方法放行、preflight OPTIONS 放行、非 /api 路径不限制。
 */

import {describe, it, expect} from 'vitest';
import express from 'express';
import http from 'http';
import {csrfGuard, shouldRejectCsrf, CSRF_CLIENT_HEADER} from './csrf-guard.js';

describe('shouldRejectCsrf（判定矩阵）', () => {
    it('安全方法（GET/HEAD/OPTIONS）永不拒绝，即使缺头', () => {
        for (const m of ['GET', 'HEAD', 'OPTIONS', 'get']) {
            expect(shouldRejectCsrf(m, '/api/anything', undefined)).toBe(false);
        }
    });

    it('写方法 + /api 路径 + 缺头 → 拒绝', () => {
        for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            expect(shouldRejectCsrf(m, '/api/execution/1', undefined)).toBe(true);
        }
    });

    it('写方法 + /api 路径 + 带头（任意值，含空串）→ 放行', () => {
        expect(shouldRejectCsrf('POST', '/api/x', '1')).toBe(false);
        expect(shouldRejectCsrf('POST', '/api/x', '')).toBe(false);
        expect(shouldRejectCsrf('POST', '/api/x', ['1'])).toBe(false);
    });

    it('写方法 + 非 /api 路径（静态资源/SPA 回退）→ 不限制', () => {
        expect(shouldRejectCsrf('POST', '/healthz', undefined)).toBe(false);
        expect(shouldRejectCsrf('POST', '/api-docs/x', undefined)).toBe(false);
        expect(shouldRejectCsrf('POST', '/apix', undefined)).toBe(false);
        expect(shouldRejectCsrf('POST', '/', undefined)).toBe(false);
    });

    it('精确匹配 /api 与 /api/... 子路径', () => {
        expect(shouldRejectCsrf('POST', '/api', undefined)).toBe(true);
        expect(shouldRejectCsrf('POST', '/api/', undefined)).toBe(true);
        expect(shouldRejectCsrf('DELETE', '/api/execution/abc/def', undefined)).toBe(true);
    });

    it('导出的头名常量为小写（Node 的 req.headers 键统一小写）', () => {
        expect(CSRF_CLIENT_HEADER).toBe('x-aico-client');
    });
});

describe('csrfGuard（Express 集成）', () => {
    function startApp(): Promise<{port: number; close: () => Promise<void>}> {
        const app = express();
        app.use(express.json());
        app.use(csrfGuard);
        app.post('/api/echo', (req, res) => res.json({ok: true, body: req.body ?? null}));
        app.get('/api/read', (_req, res) => res.json({ok: true}));
        app.post('/outside', (_req, res) => res.json({ok: true}));
        const server = http.createServer(app);
        return new Promise((resolve) => {
            server.listen(0, '127.0.0.1', () => {
                const addr = server.address() as import('net').AddressInfo;
                resolve({port: addr.port, close: () => new Promise<void>((r) => server.close(() => r()))});
            });
        });
    }

    it('POST /api 缺头 → 403 + CSRF_REJECTED；带头 → 200', async () => {
        const {port, close} = await startApp();
        try {
            const rejected = await fetch(`http://127.0.0.1:${port}/api/echo`, {method: 'POST', body: '{}'});
            expect(rejected.status).toBe(403);
            expect(await rejected.json()).toMatchObject({code: 'CSRF_REJECTED'});

            const allowed = await fetch(`http://127.0.0.1:${port}/api/echo`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json', 'X-Aico-Client': '1'},
                body: '{"a":1}',
            });
            expect(allowed.status).toBe(200);
            expect(await allowed.json()).toEqual({ok: true, body: {a: 1}});
        } finally {
            await close();
        }
    });

    it('GET /api 与 OPTIONS preflight 不受影响', async () => {
        const {port, close} = await startApp();
        try {
            expect((await fetch(`http://127.0.0.1:${port}/api/read`)).status).toBe(200);
            expect((await fetch(`http://127.0.0.1:${port}/api/echo`, {method: 'OPTIONS'})).status).not.toBe(403);
        } finally {
            await close();
        }
    });

    it('非 /api 路径的写请求不限制', async () => {
        const {port, close} = await startApp();
        try {
            expect((await fetch(`http://127.0.0.1:${port}/outside`, {method: 'POST'})).status).toBe(200);
        } finally {
            await close();
        }
    });

    it('表单类简单请求（multipart，无预检）缺头同样被拒——这正是本中间件要封的残留面', async () => {
        const {port, close} = await startApp();
        try {
            const form = new FormData();
            form.append('f', 'x');
            const res = await fetch(`http://127.0.0.1:${port}/api/echo`, {method: 'POST', body: form});
            expect(res.status).toBe(403);
        } finally {
            await close();
        }
    });
});
