/**
 * @file mcp-registry-service.test.ts
 * @description MCPRegistryService 单元测试
 *
 * 验证 adw 自有 MCP 注册中心的核心功能：
 * - CRUD（add/list/get/update/delete）
 * - 参数校验（命令必填、shell 元字符拦截、重复名称拒绝）
 * - importFromProviders：从 claude/codex/pi 配置文件导入并标记来源
 * - 导入不覆盖已存在的服务器
 * 所有文件路径通过构造选项注入临时目录，测试完全隔离。
 */

import {describe, it, expect, beforeEach, afterEach} from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {MCPRegistryService} from './mcp-registry-service.js';

describe('MCPRegistryService', () => {
    let tempDir: string;
    let registryFile: string;
    let claudeGlobalFile: string;
    let codexConfigFile: string;
    let piSettingsFile: string;
    let service: MCPRegistryService;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-registry-test-'));
        registryFile = path.join(tempDir, 'mcp-servers.json');
        claudeGlobalFile = path.join(tempDir, 'claude.json');
        codexConfigFile = path.join(tempDir, 'config.toml');
        piSettingsFile = path.join(tempDir, 'pi-settings.json');
        service = new MCPRegistryService({
            registryFile,
            claudeGlobalFile,
            claudeSettingsFile: path.join(tempDir, 'claude-settings.json'),
            codexConfigFile,
            piSettingsFile,
        });
    });

    afterEach(() => {
        fs.rmSync(tempDir, {recursive: true, force: true});
    });

    describe('CRUD', () => {
        it('adds, lists, gets, updates and deletes servers', () => {
            expect(service.list()).toEqual([]);

            const added = service.add({name: 'ones-api', command: 'npx', args: ['-y', 'ai-dev-requirements'], env: {KEY: 'V'}});
            expect(added.name).toBe('ones-api');
            expect(added.type).toBe('node'); // npx → node
            expect(added.source).toBe('manual');

            expect(service.list()).toHaveLength(1);
            expect(service.get('ones-api')?.command).toBe('npx');
            expect(service.get('missing')).toBeUndefined();

            const updated = service.update('ones-api', {command: 'node'});
            expect(updated.command).toBe('node');

            expect(service.delete('ones-api')).toBe(true);
            expect(service.delete('ones-api')).toBe(false);
            expect(service.list()).toEqual([]);
        });

        it('rejects duplicate names', () => {
            service.add({name: 'dup', command: 'node'});
            expect(() => service.add({name: 'dup', command: 'python'})).toThrow('already exists');
        });

        it('rejects empty or unsafe commands', () => {
            expect(() => service.add({name: 'x', command: ''})).toThrow('required');
            expect(() => service.add({name: 'x', command: 'node; rm -rf /'})).toThrow('invalid characters');
            expect(() => service.add({name: 'x', command: 'node', env: {K: 123 as unknown as string}})).toThrow('must be a string');
            expect(() => service.add({name: 'x', command: 'node', args: ['a', 1 as unknown as string]})).toThrow('must be an array of strings');
        });

        it('persists in standard mcpServers format and reloads', () => {
            service.add({name: 'persist-me', command: 'python server.py', args: ['server.py'], env: {K: 'V'}});

            // 磁盘格式 = 标准 mcpServers 方言（Claude/Cursor 可直接消费）
            const onDisk = JSON.parse(fs.readFileSync(registryFile, 'utf-8')) as {
                mcpServers: Record<string, {type?: string; command?: string; args?: string[]; env?: Record<string, string>}>;
            };
            expect(onDisk.mcpServers['persist-me']).toMatchObject({
                type: 'stdio',
                command: 'python server.py',
            });
            expect(onDisk.mcpServers['persist-me'].args).toEqual(['server.py']);
            expect(onDisk.mcpServers['persist-me'].env).toEqual({K: 'V'});
            expect(onDisk.servers).toBeUndefined(); // 不再写旧版 {version, servers:[...]}

            // 新实例读取同一文件
            const reloaded = new MCPRegistryService({
                registryFile,
                claudeGlobalFile,
                codexConfigFile,
                piSettingsFile,
            });
            expect(reloaded.get('persist-me')?.command).toBe('python server.py');
            expect(reloaded.get('persist-me')?.enabled).toBe(true);
        });

        it('reads legacy {version, servers:[...]} format and migrates on save', () => {
            fs.writeFileSync(registryFile, JSON.stringify({
                version: 1,
                servers: [{name: 'legacy', type: 'custom', command: 'node', args: ['s.mjs'], env: {}, enabled: false, source: 'claude'}],
            }), 'utf-8');

            expect(service.get('legacy')?.command).toBe('node');
            expect(service.get('legacy')?.enabled).toBe(false);
            expect(service.get('legacy')?.source).toBe('claude');

            // 触发保存 → 文件迁移为标准格式（disabled / source 保留）
            service.add({name: 'extra', command: 'python'});
            const onDisk = JSON.parse(fs.readFileSync(registryFile, 'utf-8')) as {
                mcpServers: Record<string, {disabled?: boolean; source?: string}>;
            };
            expect(onDisk.mcpServers.legacy).toMatchObject({disabled: true, source: 'claude'});
            expect(onDisk.mcpServers.extra).toBeDefined();
        });

        it('round-trips disabled state through standard format', () => {
            service.add({name: 'toggle-me', command: 'node', args: ['s.mjs']});
            service.update('toggle-me', {enabled: false});
            const onDisk = JSON.parse(fs.readFileSync(registryFile, 'utf-8')) as {
                mcpServers: Record<string, {disabled?: boolean}>;
            };
            expect(onDisk.mcpServers['toggle-me'].disabled).toBe(true);
            expect(service.get('toggle-me')?.enabled).toBe(false);
        });

        it('returns empty list when registry file is corrupted', () => {
            fs.writeFileSync(registryFile, '{not valid json', 'utf-8');
            expect(service.list()).toEqual([]);
        });

        it('支持 http 型条目（远程 MCP：url + 可选 headers）', () => {
            fs.writeFileSync(registryFile, JSON.stringify({
                mcpServers: {
                    'remote-notion': {
                        type: 'http',
                        url: 'https://mcp.notion.com/mcp',
                        headers: {Authorization: 'Bearer test-token'},
                    },
                },
            }), 'utf-8');

            const rec = service.get('remote-notion')!;
            expect(rec).toBeDefined();
            expect(rec.url).toBe('https://mcp.notion.com/mcp');
            expect(rec.type).toBe('http');
            expect(rec.headers).toEqual({Authorization: 'Bearer test-token'});
            expect(rec.enabled).toBe(true);
        });

        it('http 型 add/update/delete（command 非必填，url 必填且须 http/https）', () => {
            service.add({name: 'remote-x', command: '', args: [], env: {}, type: 'http', url: 'https://x.com/mcp'});
            expect(service.get('remote-x')?.url).toBe('https://x.com/mcp');

            // 非 http/https 协议拒绝（SSRF 防护：file:/ftp: 等一律不接）
            expect(() => service.add({name: 'bad', command: '', args: [], env: {}, type: 'http', url: 'file:///etc/passwd'})).toThrow(/http/);
            expect(() => service.add({name: 'bad2', command: '', args: [], env: {}, type: 'http', url: 'ftp://x'})).toThrow(/http/);

            service.update('remote-x', {headers: {Authorization: 'Bearer new'}});
            expect(service.get('remote-x')?.headers).toEqual({Authorization: 'Bearer new'});
            expect(service.delete('remote-x')).toBe(true);
        });

        it('http 型条目 round-trip 保存后保留 url/headers/type', () => {
            service.add({name: 'remote-y', command: '', args: [], env: {}, type: 'sse', url: 'https://y.com/sse', headers: {'X-Key': 'k1'}});
            const onDisk = JSON.parse(fs.readFileSync(registryFile, 'utf-8')) as {
                mcpServers: Record<string, {type?: string; url?: string; headers?: Record<string, string>}>;
            };
            expect(onDisk.mcpServers['remote-y']).toMatchObject({type: 'sse', url: 'https://y.com/sse'});
            expect(onDisk.mcpServers['remote-y'].headers?.['X-Key']).toMatch(/^enc:v1:/);
            expect(service.get('remote-y')?.headers).toEqual({'X-Key': 'k1'});
            // update() 同样拦截非法远程 URL
            expect(() => service.update('remote-y', {url: 'file:///etc/passwd'})).toThrow(/http/);
            // 重新 load 不丢
            expect(service.get('remote-y')?.url).toBe('https://y.com/sse');
            expect(service.get('remote-y')?.type).toBe('sse');
        });
    });

    describe('importFromProviders', () => {
        it('imports servers from claude/codex/pi configs with source tags', () => {
            // Claude 全局配置
            fs.writeFileSync(claudeGlobalFile, JSON.stringify({
                mcpServers: {
                    'ones-api': {command: 'cmd', args: ['/c', 'npx', 'ai-dev-requirements']},
                    'memory': {command: 'cmd', args: ['/c', 'npx', 'server-memory']},
                },
            }), 'utf-8');
            // Codex config.toml
            fs.writeFileSync(codexConfigFile, [
                '[mcp_servers.github]',
                'command = "npx"',
                'args = ["-y", "@github/mcp"]',
                '',
                '[mcp_servers.db]',
                'command = "docker run mcp-db"',
            ].join('\n'), 'utf-8');
            // Pi settings.json
            fs.writeFileSync(piSettingsFile, JSON.stringify({
                defaultProvider: 'deepseek',
                mcpServers: {
                    'pi-server': {command: 'node', args: ['pi-mcp.js']},
                },
            }), 'utf-8');

            const stats = service.importFromProviders();

            expect(stats.imported).toBe(5); // 2 claude + 2 codex + 1 pi，无重名
            expect(stats.sources.claude).toBe(2);
            expect(stats.sources.codex).toBe(2);
            expect(stats.sources.pi).toBe(1);

            const list = service.list();
            expect(list).toHaveLength(5);
            expect(service.get('ones-api')?.source).toBe('claude');
            expect(service.get('github')?.source).toBe('codex');
            expect(service.get('pi-server')?.source).toBe('pi');
            expect(service.get('db')?.type).toBe('docker');
        });

        it('does not overwrite existing registry entries', () => {
            service.add({name: 'ones-api', command: 'my-custom-command', source: 'manual'});
            fs.writeFileSync(claudeGlobalFile, JSON.stringify({
                mcpServers: {'ones-api': {command: 'npx'}},
            }), 'utf-8');

            const stats = service.importFromProviders();
            expect(stats.imported).toBe(0);
            expect(service.get('ones-api')?.command).toBe('my-custom-command');
            expect(service.get('ones-api')?.source).toBe('manual');
        });

        it('is safe when provider configs do not exist', () => {
            const stats = service.importFromProviders();
            expect(stats.imported).toBe(0);
            expect(service.list()).toEqual([]);
        });

        it('实际导入时触发全量变更通知（name=null）', () => {
            fs.writeFileSync(codexConfigFile, [
                '[mcp_servers.test-provider]',
                'command = "node"',
                'args = ["server.js"]',
                '',
            ].join('\n'));
            const events: Array<string | null> = [];
            service.onConfigChanged((name) => events.push(name));
            service.importFromProviders();
            expect(events).toContain(null);
        });
    });

    describe('onConfigChanged（变更通知，网关凭据热更新依据）', () => {
        it('http 型 testConnection：fetch 探测 URL 可达性（非 spawn）', async () => {
            service.add({name: 'remote-t', command: '', args: [], env: {}, type: 'http', url: 'https://example.invalid-endpoint.test/mcp'});
            // 不可达域名 → error 状态（不抛出）；fetch 由底层快速失败
            const result = await service.testConnection('remote-t', 3000);
            expect(result.status).toBe('error');
            expect(result.message).not.toContain('spawn');
        });
        it('add/update/delete 各触发一次携带 name 的通知', () => {
            const events: Array<string | null> = [];
            service.onConfigChanged((name) => events.push(name));

            service.add({name: 'ones-api', command: 'node', args: ['ones.js'], env: {ONES_PASSWORD: 'old'}});
            service.update('ones-api', {env: {ONES_PASSWORD: 'new'}});
            expect(service.delete('ones-api')).toBe(true);

            expect(events).toEqual(['ones-api', 'ones-api', 'ones-api']);
        });

        it('多个监听器都收到通知；删除不存在的服务器不触发', () => {
            const a: Array<string | null> = [];
            const b: Array<string | null> = [];
            service.onConfigChanged((name) => a.push(name));
            service.onConfigChanged((name) => b.push(name));

            service.add({name: 'x', command: 'node'});
            expect(service.delete('not-exist')).toBe(false);

            expect(a).toEqual(['x']);
            expect(b).toEqual(['x']);
        });

        it('未注册监听器时变更不报错', () => {
            expect(() => service.add({name: 'y', command: 'node'})).not.toThrow();
        });
    });
});
