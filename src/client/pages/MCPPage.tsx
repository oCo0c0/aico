/**
 * @file MCPPage.tsx
 * @description MCP（Model Context Protocol）服务器配置管理页面。
 *
 * MCP 是一种协议，允许 AI 代理通过标准化接口与外部工具和数据源进行交互。
 * 本页面提供以下功能：
 * - 查看已配置的 MCP 服务器列表及其连接状态
 * - 添加新的 MCP 服务器配置（支持 stdio 和 sse 两种传输类型）
 * - 编辑已有服务器的配置参数（命令、参数、环境变量、启用状态）
 * - 删除不再需要的服务器配置
 * - 测试服务器的连接状态（通过后端 API 发起连接测试）
 * - 一键"全部检测"：并发 3 批量测试所有已启用的服务器，汇总成功/失败数量
 *
 * 页面布局：左侧为服务器列表，右侧为编辑/创建表单
 */

import {useState, useEffect, useCallback} from 'react';
import {useTranslation} from 'react-i18next';
import {Joyride} from 'react-joyride';
import {useGuide} from '../guides/useGuide';
import {apiGet, apiPost, apiPut, apiDelete} from '../api';
import {cn} from '../lib/utils';
import {Button} from '../components/ui/button';
import {Input} from '../components/ui/input';
import {Card, CardContent} from '../components/ui/card';
import {SectionHeader} from './settings/SectionHeader';
import {Badge} from '../components/ui/badge';
import {
    Plus,
    Trash2,
    Plug,
    Loader2,
    Save,
    X,
    Wifi,
    Server,
    AlertCircle,
    RefreshCw,
} from 'lucide-react';

/**
 * MCP 服务器配置接口
 * @description 定义单个 MCP 服务器的完整配置信息
 */
interface MCPServerConfig {
    /** 服务器唯一名称标识 */
    name: string;
    /** 传输协议类型：stdio（标准输入输出）或 sse（Server-Sent Events） */
    type: string;
    /** 启动服务器的可执行命令 */
    command: string;
    /** 传递给命令的参数列表 */
    args: string[];
    /** 环境变量键值对 */
    env: Record<string, string>;
    /** 远程型（http/sse）端点 URL；存在即视为远程型 */
    url?: string;
    /** 远程型：请求头 */
    headers?: Record<string, string>;
    /** 是否启用该服务器 */
    enabled: boolean;
    /** 连接状态（可选）：已连接、已断开、连接错误 */
    status?: 'connected' | 'disconnected' | 'error';
}

/**
 * MCP 服务器配置管理页面组件
 *
 * @description 提供完整的 MCP 服务器 CRUD 管理界面：
 * - 左侧面板：服务器列表，每个卡片显示名称、状态、命令和操作按钮
 * - 右侧面板：创建/编辑表单，包含名称、类型、命令、参数、环境变量和启用状态配置
 * - 支持连接测试功能，验证服务器是否可正常连接
 * - 错误提示以顶部横幅形式展示
 *
 * @component
 * @example
 * // 作为设置中心分类嵌入（旧 /mcp 路由已重定向至 /settings/mcp）
 * <Route path="/settings/:section" element={<SettingsPage />} />
 */
export default function MCPPage() {
    const {t} = useTranslation();
    const {run: guideRun, steps: guideSteps, handleJoyrideEvent} = useGuide('mcp');
    // 服务器列表和加载状态
    const [servers, setServers] = useState<MCPServerConfig[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // 编辑和创建模式状态
    const [editing, setEditing] = useState<MCPServerConfig | null>(null); // 当前正在编辑的服务器配置
    const [creating, setCreating] = useState(false); // 是否处于创建模式
    const [testingNames, setTestingNames] = useState<string[]>([]); // 正在测试连接的服务器名称列表（批量检测时多个并发）
    const [lastChecked, setLastChecked] = useState<Record<string, number>>({}); // 每个服务器最近一次连接测试的时间戳（仅前端记录，刷新后丢失）
    const [testAllRunning, setTestAllRunning] = useState(false); // 是否正在执行"全部检测"
    const [testAllResult, setTestAllResult] = useState<{ ok: number; fail: number } | null>(null); // 最近一次"全部检测"的汇总结果

    // 表单字段状态
    const [formName, setFormName] = useState('');
    const [formType, setFormType] = useState('stdio'); // 传输类型：stdio / http / sse
    const [formCommand, setFormCommand] = useState('');
    const [formArgs, setFormArgs] = useState(''); // 空格分隔的参数字符串
    const [formEnv, setFormEnv] = useState(''); // 每行一个 KEY=VALUE 格式的环境变量
    const [formEnabled, setFormEnabled] = useState(true); // 默认启用
    const [formUrl, setFormUrl] = useState(''); // 远程型：MCP 端点 URL
    const [formHeaders, setFormHeaders] = useState(''); // 远程型：每行一个 KEY=VALUE 请求头

    /**
     * 从后端 API 获取所有 MCP 服务器配置列表
     */
    const fetchServers = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await apiGet<MCPServerConfig[]>('/mcp-servers');
            setServers(data);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to fetch MCP servers';
            setError(msg);
        } finally {
            setLoading(false);
        }
    }, []);

    // 组件挂载时加载服务器列表
    useEffect(() => {
        fetchServers();
    }, [fetchServers]);

    /** 重置所有表单字段到默认值 */
    const resetForm = () => {
        setFormName('');
        setFormType('stdio');
        setFormCommand('');
        setFormArgs('');
        setFormEnv('');
        setFormEnabled(true);
        setFormUrl('');
        setFormHeaders('');
    };

    /**
     * 进入编辑模式，将选中服务器的配置填充到表单中
     * @param server - 要编辑的服务器配置对象
     */
    const startEdit = (server: MCPServerConfig) => {
        setEditing(server);
        setCreating(false);
        setFormName(server.name);
        setFormType(server.url ? (server.type === 'sse' ? 'sse' : 'http') : server.type);
        setFormCommand(server.command);
        // 将参数数组转换为空格分隔的字符串用于表单展示
        setFormArgs(server.args.join(' '));
        // 将环境变量对象转换为每行一个 KEY=VALUE 的文本格式
        setFormEnv(Object.entries(server.env).map(([k, v]) => `${k}=${v}`).join('\n'));
        setFormEnabled(server.enabled);
        // 远程型字段
        setFormUrl(server.url ?? '');
        setFormHeaders(Object.entries(server.headers ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'));
    };

    /** 进入创建模式，清空表单 */
    const startCreate = () => {
        setCreating(true);
        setEditing(null);
        resetForm();
    };

    /** 取消编辑/创建，恢复初始状态 */
    const cancelForm = () => {
        setCreating(false);
        setEditing(null);
        resetForm();
    };

    /**
     * 解析环境变量文本为键值对对象
     * @param envStr - 每行一个 KEY=VALUE 格式的环境变量文本
     * @returns 解析后的环境变量键值对对象
     */
    const parseEnv = (envStr: string): Record<string, string> => {
        const env: Record<string, string> = {};
        envStr.split('\n').filter(Boolean).forEach((line) => {
            const idx = line.indexOf('=');
            if (idx > 0) {
                env[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
            }
        });
        return env;
    };

    /**
     * 保存服务器配置（创建或更新）
     * 根据当前模式（creating/editing）调用不同的 API 端点
     */
    const handleSave = async () => {
        // 远程型（http/sse）：url 必填，command/args 不适用
        const isRemote = formType === 'http' || formType === 'sse';
        if (isRemote && !formUrl.trim()) {
            setError(t('mcp.urlRequired'));
            return;
        }
        // 构建提交数据：将表单字符串字段转换为后端所需的格式
        const payload: MCPServerConfig & {url?: string; headers?: Record<string, string>} = {
            name: formName.trim(),
            type: formType,
            command: isRemote ? '' : formCommand.trim(),
            args: isRemote ? [] : (formArgs.trim() ? formArgs.trim().split(/\s+/) : []), // 按空格拆分为参数数组
            env: parseEnv(formEnv), // 解析环境变量文本
            enabled: formEnabled,
            ...(isRemote ? {
                url: formUrl.trim(),
                headers: parseEnv(formHeaders),
            } : {}),
        };

        try {
            if (creating) {
                // 创建新服务器
                await apiPost('/mcp-servers', payload);
            } else if (editing) {
                // 更新已有服务器（名称作为 URL 路径参数，需 URL 编码）
                await apiPut(`/mcp-servers/${encodeURIComponent(editing.name)}`, payload);
            }
            cancelForm(); // 保存成功后关闭表单
            fetchServers(); // 刷新服务器列表
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to save';
            setError(msg);
        }
    };

    /**
     * 删除指定的服务器配置
     * @param name - 要删除的服务器名称
     */
    const handleDelete = async (name: string) => {
        if (!confirm(t('mcp.deleteConfirm', {name}))) return; // 弹出确认对话框
        try {
            await apiDelete(`/mcp-servers/${encodeURIComponent(name)}`);
            // 如果删除的是当前正在编辑的服务器，则关闭编辑表单
            if (editing?.name === name) cancelForm();
            fetchServers(); // 刷新服务器列表
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to delete';
            setError(msg);
        }
    };

    /**
     * 测试指定服务器的连接状态
     * 通过后端 API 发起连接测试，并根据返回结果更新本地状态
     * @param name - 要测试的服务器名称
     * @returns 测试是否成功（后端返回 connected 视为成功，其余情况视为失败）
     */
    const testConnection = async (name: string): Promise<boolean> => {
        setTestingNames((prev) => (prev.includes(name) ? prev : [...prev, name])); // 标记正在测试的服务器，用于显示加载状态
        try {
            const result = await apiPost<{ status: string; message: string }>(
                `/mcp-servers/${encodeURIComponent(name)}/test`
            );
            // 根据测试结果更新服务器的连接状态
            setServers((prev) =>
                prev.map((s) =>
                    s.name === name
                        ? {...s, status: result.status === 'connected' ? 'connected' : 'error'}
                        : s
                )
            );
            setLastChecked((prev) => ({...prev, [name]: Date.now()})); // 记录最近一次检测时间
            return result.status === 'connected';
        } catch {
            // 测试请求失败时标记该服务器状态为错误
            setServers((prev) =>
                prev.map((s) => (s.name === name ? {...s, status: 'error'} : s))
            );
            setLastChecked((prev) => ({...prev, [name]: Date.now()}));
            return false;
        } finally {
            setTestingNames((prev) => prev.filter((n) => n !== name)); // 清除测试中标记
        }
    };

    /**
     * 全部检测：对所有已启用的服务器并发执行连接测试（每批最多 3 个）
     * 完成后汇总展示 "N 成功 / M 失败"；enabled=false 的服务器不参与
     */
    const testAllConnections = async () => {
        const targets = servers.filter((s) => s.enabled);
        setTestAllResult(null);
        if (targets.length === 0) {
            setTestAllResult({ok: 0, fail: 0}); // 无已启用服务器，渲染时改显示"没有已启用的服务器"
            return;
        }
        setTestAllRunning(true);
        let ok = 0;
        let fail = 0;
        const CONCURRENCY = 3; // 并发上限：分批执行，每批 3 个
        try {
            for (let i = 0; i < targets.length; i += CONCURRENCY) {
                const batch = targets.slice(i, i + CONCURRENCY);
                const results = await Promise.all(batch.map((s) => testConnection(s.name)));
                results.forEach((success) => (success ? ok++ : fail++));
            }
        } finally {
            setTestAllRunning(false);
            setTestAllResult({ok, fail});
        }
    };

    /**
     * 根据服务器状态返回对应的指示圆点元素（含 tooltip 文案）
     * - enabled=false：灰色圆点，提示"已禁用"
     * - 有最近检测时间时，tooltip 追加上次检测时间
     * @param server - 服务器配置对象
     * @returns 带原生 title 提示的圆点指示器 JSX 元素
     */
    const statusIcon = (server: MCPServerConfig) => {
        if (!server.enabled) {
            return (
                <span
                    className="h-2.5 w-2.5 rounded-full bg-muted-foreground/40"
                    title={t('mcp.disabled')}
                />
            );
        }
        const checkedAt = lastChecked[server.name];
        const timeTip = checkedAt ? ` · ${t('mcp.lastChecked', {time: new Date(checkedAt).toLocaleTimeString()})}` : '';
        switch (server.status) {
            case 'connected':
                return (
                    <span
                        className="h-2.5 w-2.5 rounded-full bg-emerald-500"
                        title={`${t('mcp.statusConnected')}${timeTip}`}
                    />
                );
            case 'error':
                return (
                    <span
                        className="h-2.5 w-2.5 rounded-full bg-red-500"
                        title={`${t('mcp.statusError')}${timeTip}`}
                    />
                );
            case 'disconnected':
                return (
                    <span
                        className="h-2.5 w-2.5 rounded-full bg-amber-500"
                        title={`${t('mcp.statusDisconnected')}${timeTip}`}
                    />
                );
            default:
                return (
                    <span
                        className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30"
                        title={t('mcp.statusUnknown')}
                    />
                );
        }
    };

    return (
        <div className="p-6 h-full flex flex-col">
            {/* 全局错误提示横幅 */}
            {error && (
                <div
                    className="mb-4 flex items-start gap-3 rounded-lg border border-destructive/50 bg-destructive/10 p-3">
                    <AlertCircle className="h-4 w-4 text-destructive mt-0.5 flex-shrink-0"/>
                    <p className="text-sm text-destructive">{error}</p>
                </div>
            )}

            {/* 页头：与设置中心其他分区一致 */}
            <SectionHeader
                icon={Plug}
                title={t('mcp.title')}
                description={t('mcp.subtitle')}
            />

            <div className="flex-1 flex gap-4 min-h-0 mt-4">
                {/* 左侧面板：MCP 服务器列表 */}
                <div className="w-80 flex flex-col flex-shrink-0">
                    <div className="flex gap-2 mb-3">
                        <Button onClick={startCreate} className="flex-1" size="sm" data-tour="mcp-add-btn">
                            <Plus className="h-4 w-4 mr-1"/>
                            {t('mcp.addServer')}
                        </Button>
                        {/* 全部检测：并发 3 测试所有已启用的服务器 */}
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={testAllConnections}
                            disabled={testAllRunning || loading}
                            title={t('mcp.testAll')}
                        >
                            {testAllRunning ? (
                                <Loader2 className="h-4 w-4 animate-spin mr-1"/>
                            ) : (
                                <Wifi className="h-4 w-4 mr-1"/>
                            )}
                            {testAllRunning ? t('mcp.testAllRunning') : t('mcp.testAll')}
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={fetchServers}
                            disabled={loading}
                            title={t('mcp.reload')}
                        >
                            {loading ? (
                                <Loader2 className="h-4 w-4 animate-spin"/>
                            ) : (
                                <RefreshCw className="h-4 w-4"/>
                            )}
                        </Button>
                    </div>
                    {/* 全部检测汇总结果 */}
                    {!testAllRunning && testAllResult && (
                        servers.some((s) => s.enabled) ? (
                            <p className={cn(
                                'text-xs mb-2',
                                testAllResult.fail === 0 ? 'text-emerald-500' : 'text-amber-500'
                            )}>
                                {t('mcp.testAllResult', {ok: testAllResult.ok, fail: testAllResult.fail})}
                            </p>
                        ) : (
                            <p className="text-xs text-muted-foreground mb-2">{t('mcp.testAllNoEnabled')}</p>
                        )
                    )}
                    <div className="flex-1 overflow-y-auto space-y-2" data-tour="mcp-server-list">
                        {/* 加载中状态 */}
                        {loading && (
                            <div className="flex items-center justify-center py-8">
                                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground"/>
                            </div>
                        )}
                        {/* 空状态：无服务器配置 */}
                        {!loading && servers.length === 0 && (
                            <div className="flex flex-col items-center justify-center py-8 gap-2">
                                <Server className="h-8 w-8 text-muted-foreground/50"/>
                                <p className="text-xs text-muted-foreground">{t('mcp.noServers')}</p>
                            </div>
                        )}
                        {/* 渲染每个服务器配置卡片 */}
                        {servers.map((server) => (
                            <Card
                                key={server.name}
                                className={cn(
                                    'cursor-pointer transition-all duration-150 hover:border-primary/50',
                                    // 当前编辑中的服务器卡片高亮显示
                                    editing?.name === server.name && 'border-primary ring-1 ring-primary/20',
                                    // 已禁用的服务器整体弱化显示
                                    !server.enabled && 'opacity-60'
                                )}
                                onClick={() => startEdit(server)}
                            >
                                <CardContent className="p-3">
                                    <div className="flex items-center gap-2">
                                        {/* 连接状态指示圆点（含 tooltip） */}
                                        {statusIcon(server)}
                                        <span className="text-sm font-medium flex-1 truncate">{server.name}</span>
                                        {/* 启用/禁用状态徽章 */}
                                        <Badge variant={server.enabled ? 'success' : 'secondary'}
                                               className="text-[10px]">
                                            {server.enabled ? t('mcp.on') : t('mcp.off')}
                                        </Badge>
                                    </div>
                                    {/* 显示启动命令和参数 */}
                                    <p className="text-xs text-muted-foreground mt-1.5 truncate font-mono">
                                        {server.command} {server.args.join(' ')}
                                    </p>
                                    {/* 最近一次连接测试时间（仅前端记录，刷新后丢失） */}
                                    {lastChecked[server.name] && (
                                        <p className="text-[10px] text-muted-foreground mt-1">
                                            {t('mcp.lastChecked', {time: new Date(lastChecked[server.name]).toLocaleTimeString()})}
                                        </p>
                                    )}
                                    {/* 操作按钮：测试连接和删除 */}
                                    <div className="mt-2.5 flex gap-2">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="h-7 text-xs"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                testConnection(server.name);
                                            }}
                                            disabled={testingNames.includes(server.name)} // 测试中时禁用按钮
                                        >
                                            {testingNames.includes(server.name) ? (
                                                <Loader2 className="h-3 w-3 animate-spin mr-1"/>
                                            ) : (
                                                <Wifi className="h-3 w-3 mr-1"/>
                                            )}
                                            {t('mcp.test')}
                                        </Button>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="h-7 text-xs text-destructive hover:text-destructive"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleDelete(server.name);
                                            }}
                                        >
                                            <Trash2 className="h-3 w-3 mr-1"/>
                                            {t('common.delete')}
                                        </Button>
                                    </div>
                                </CardContent>
                            </Card>
                        ))}
                    </div>
                </div>

                {/* 右侧面板：创建/编辑表单 */}
                {(creating || editing) && (
                    <Card className="flex-1 overflow-y-auto">
                        <div className="p-4">
                            {/* 表单标题：根据模式显示不同的标题 */}
                            <h3 className="text-sm font-medium mb-4">
                                {creating ? t('mcp.addTitle') : t('mcp.editTitle', {name: editing?.name})}
                            </h3>
                            <div className="space-y-4">
                                {/* 服务器名称（编辑模式下不可修改） */}
                                <div>
                                    <label
                                        className="block text-xs font-medium text-muted-foreground mb-1.5">{t('mcp.name')}</label>
                                    <Input
                                        value={formName}
                                        onChange={(e) => setFormName(e.target.value)}
                                        disabled={!!editing} // 编辑模式下名称不可更改
                                    />
                                </div>
                                {/* 传输类型选择：stdio（本地进程）/ http（远程 Streamable HTTP）/ sse（远程事件流） */}
                                <div>
                                    <label
                                        className="block text-xs font-medium text-muted-foreground mb-1.5">{t('mcp.type')}</label>
                                    <select
                                        value={formType}
                                        onChange={(e) => setFormType(e.target.value)}
                                        className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                    >
                                        <option value="stdio">stdio（本地进程）</option>
                                        <option value="http">http（远程 Streamable HTTP）</option>
                                        <option value="sse">sse（远程事件流）</option>
                                    </select>
                                </div>
                                {/* 远程型：端点 URL（SSRF 防护：仅 http/https） */}
                                {(formType === 'http' || formType === 'sse') && (
                                    <div>
                                        <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                            {t('mcp.url')}
                                            <span className="ml-1 font-normal text-muted-foreground/60">(http/https)</span>
                                        </label>
                                        <Input
                                            value={formUrl}
                                            onChange={(e) => setFormUrl(e.target.value)}
                                            placeholder="https://mcp.example.com/mcp"
                                            className="font-mono"
                                        />
                                    </div>
                                )}
                                {/* 远程型：请求头（Authorization 等认证） */}
                                {(formType === 'http' || formType === 'sse') && (
                                    <div>
                                        <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                                            {t('mcp.headers')}
                                        </label>
                                        <textarea
                                            value={formHeaders}
                                            onChange={(e) => setFormHeaders(e.target.value)}
                                            placeholder="Authorization=Bearer your-token"
                                            rows={2}
                                            className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-none"
                                        />
                                    </div>
                                )}
                                {/* 启动命令（仅 stdio 型） */}
                                {formType === 'stdio' && (
                                <div>
                                    <label
                                        className="block text-xs font-medium text-muted-foreground mb-1.5">{t('mcp.command')}</label>
                                    <Input
                                        value={formCommand}
                                        onChange={(e) => setFormCommand(e.target.value)}
                                        placeholder={t('mcp.commandPlaceholder')}
                                    />
                                </div>
                                )}
                                {/* 命令参数（空格分隔；仅 stdio 型） */}
                                {formType === 'stdio' && (
                                <div>
                                    <label
                                        className="block text-xs font-medium text-muted-foreground mb-1.5">{t('mcp.arguments')}</label>
                                    <Input
                                        value={formArgs}
                                        onChange={(e) => setFormArgs(e.target.value)}
                                        placeholder={t('mcp.argumentsPlaceholder')}
                                    />
                                </div>
                                )}
                                {/* 环境变量（每行一个 KEY=VALUE） */}
                                <div>
                                    <label
                                        className="block text-xs font-medium text-muted-foreground mb-1.5">{t('mcp.envVars')}</label>
                                    <textarea
                                        value={formEnv}
                                        onChange={(e) => setFormEnv(e.target.value)}
                                        placeholder={t('mcp.envVarsPlaceholder')}
                                        rows={4}
                                        className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm font-mono shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-none"
                                    />
                                </div>
                                {/* 启用/禁用开关 */}
                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        checked={formEnabled}
                                        onChange={(e) => setFormEnabled(e.target.checked)}
                                        className="rounded border-input"
                                        id="enabled-check"
                                    />
                                    <label htmlFor="enabled-check" className="text-sm">{t('mcp.enabled')}</label>
                                </div>
                                {/* 表单操作按钮：保存和取消 */}
                                <div className="flex gap-2 pt-2">
                                    <Button onClick={handleSave} size="sm">
                                        <Save className="h-4 w-4 mr-1"/>
                                        {creating ? t('common.create') : t('common.save')}
                                    </Button>
                                    <Button variant="outline" size="sm" onClick={cancelForm}>
                                        <X className="h-4 w-4 mr-1"/>
                                        {t('common.cancel')}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    </Card>
                )}

                {/* 未选中任何服务器时的空状态提示 */}
                {!creating && !editing && (
                    <Card className="flex-1 flex items-center justify-center">
                        <div className="flex flex-col items-center gap-3">
                            <Plug className="h-10 w-10 text-muted-foreground/30"/>
                            <p className="text-sm text-muted-foreground">{t('mcp.emptyState')}</p>
                        </div>
                    </Card>
                )}
            </div>
            <Joyride
                steps={guideSteps}
                run={guideRun}
                onEvent={handleJoyrideEvent}
                continuous
                options={{
                    showProgress: true,
                    skipBeacon: true,
                    primaryColor: '#f87171',
                    buttons: ['back', 'close', 'primary', 'skip'],
                    zIndex: 10000
                }}
            />
        </div>
    );
}
