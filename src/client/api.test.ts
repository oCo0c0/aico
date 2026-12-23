/**
 * @file apiFetch 单元测试
 * @description 验证 CSRF 防护头注入：默认带 X-Aico-Client、不覆盖调用方显式值、
 *              合并而非替换调用方其他 headers、init 其他字段透传。
 */

import {describe, it, expect, vi, afterEach} from 'vitest';
import {apiFetch} from './api';

afterEach(() => vi.unstubAllGlobals());

describe('apiFetch', () => {
    it('无 headers 时自动注入 X-Aico-Client', async () => {
        const spy = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
        vi.stubGlobal('fetch', spy);
        await apiFetch('/api/x', {method: 'POST'});
        const init = spy.mock.calls[0][1]!;
        expect((init.headers as Headers).get('X-Aico-Client')).toBe('1');
    });

    it('调用方显式传入 X-Aico-Client（任意大小写）时不覆盖', async () => {
        const spy = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
        vi.stubGlobal('fetch', spy);
        await apiFetch('/api/x', {method: 'POST', headers: {'x-aico-client': 'custom'}});
        const init = spy.mock.calls[0][1]!;
        expect((init.headers as Headers).get('X-Aico-Client')).toBe('custom');
    });

    it('合并调用方其他 headers（Content-Type 等保留）', async () => {
        const spy = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
        vi.stubGlobal('fetch', spy);
        await apiFetch('/api/x', {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Authorization: 'Bearer t'},
            body: '{"a":1}',
        });
        const init = spy.mock.calls[0][1]!;
        const h = init.headers as Headers;
        expect(h.get('Content-Type')).toBe('application/json');
        expect(h.get('Authorization')).toBe('Bearer t');
        expect(h.get('X-Aico-Client')).toBe('1');
        expect(init.body).toBe('{"a":1}');
    });

    it('FormData 请求（简单请求）也带头——这是服务端要求的关键场景', async () => {
        const spy = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
        vi.stubGlobal('fetch', spy);
        const form = new FormData();
        form.append('f', 'x');
        await apiFetch('/api/upload', {method: 'POST', body: form});
        const init = spy.mock.calls[0][1]!;
        expect((init.headers as Headers).get('X-Aico-Client')).toBe('1');
        expect(init.body).toBe(form);
    });

    it('透传 Response 与 signal', async () => {
        const controller = new AbortController();
        const resp = new Response('{"ok":true}', {status: 201});
        const spy = vi.fn(async (_url: string, _init?: RequestInit) => resp);
        vi.stubGlobal('fetch', spy);
        const out = await apiFetch('/api/x', {method: 'GET', signal: controller.signal});
        expect(out).toBe(resp);
        const init = spy.mock.calls[0][1]!;
        expect(init.signal).toBe(controller.signal);
    });
});
