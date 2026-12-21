/**
 * @module csrf-guard
 * @description CSRF 防护中间件（本地无 apiKey 场景的兜底）
 *
 * 策略：`/api` 下的非安全方法（POST/PUT/PATCH/DELETE 等）必须携带自定义请求头
 * `X-Aico-Client`，否则 403。
 *
 * 原理：浏览器对带自定义头的跨域请求必先发 preflight（OPTIONS）；CORS 中间件不为
 * 非白名单来源放行，preflight 失败后真实请求不会发出。因此恶意网页无法伪造写请求。
 * 这补上了 CORS 本身封不住的「简单请求」残留面——`multipart/form-data` 表单、
 * `application/x-www-form-urlencoded`、`text/plain`、无 Content-Type 的请求都不触发
 * preflight，光靠 CORS 响应头拦不住它们到达服务端。
 *
 * 读接口（GET/HEAD/OPTIONS）不限制：读无副作用，且 preflight 本身就是 OPTIONS。
 * 非 /api 路径（静态资源、SPA 回退）不限制。
 */

import type {Request, Response, NextFunction} from 'express';

/** 前端标识写请求的自定义头（任何非空值即可；存在性即证明请求经过了 preflight） */
export const CSRF_CLIENT_HEADER = 'x-aico-client';

/** 不受 CSRF 保护的安全方法（RFC 7231 §4.2.1：只读、无副作用） */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** 受保护的路径前缀（带尾部斜杠：精确匹配 /api/... 子路径，/apix、/api-docs 之类静态资源不受影响） */
const PROTECTED_PREFIX = '/api';

/**
 * 判定一个请求是否应被 CSRF 防护拒绝（纯函数，便于单测）
 */
export function shouldRejectCsrf(method: string, path: string, headerValue: string | string[] | undefined): boolean {
    if (SAFE_METHODS.has(method.toUpperCase())) return false;
    if (!(path === PROTECTED_PREFIX || path.startsWith(`${PROTECTED_PREFIX}/`))) return false;
    return headerValue === undefined;
}

/**
 * Express 中间件：拒绝未携带 X-Aico-Client 的 /api 写请求
 */
export function csrfGuard(req: Request, res: Response, next: NextFunction): void {
    if (shouldRejectCsrf(req.method, req.path, req.headers[CSRF_CLIENT_HEADER])) {
        res.status(403).json({
            code: 'CSRF_REJECTED',
            message: `Missing ${CSRF_CLIENT_HEADER} header (cross-site write rejected)`,
        });
        return;
    }
    next();
}
