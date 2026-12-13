/**
 * @module markdown-utils
 * @description Markdown 文本提取公共工具
 */

/**
 * 从 Markdown 内容提取描述。
 * 规则：
 *   1. 如果存在 YAML frontmatter（--- 包裹），优先读取 `description:` 字段；
 *   2. 无 frontmatter 或字段缺失时，跳过空行，首行非标题内容直接用；
 *   3. 首行是标题则取标题文本。超 100 字符截断加省略号。
 */
export function extractDescription(content: string): string {
    const lines = content.split('\n');
    let inFrontmatter = false;
    let frontmatterSeen = false;

    for (const line of lines) {
        const trimmed = line.trim();

        // YAML frontmatter 定界符
        if (trimmed === '---') {
            if (!frontmatterSeen) {
                frontmatterSeen = true;
                inFrontmatter = true;
                continue;
            } else if (inFrontmatter) {
                inFrontmatter = false;
                continue;
            }
        }

        // 在 frontmatter 内部：查找 description 字段
        if (inFrontmatter) {
            const descMatch = trimmed.match(/^description:\s*(.+)$/);
            if (descMatch) {
                const desc = descMatch[1].trim().replace(/^["']|["']$/g, '');
                return desc.length > 100 ? desc.substring(0, 100) + '...' : desc;
            }
            continue;
        }

        // frontmatter 外部：原有逻辑
        if (!trimmed) continue;
        if (trimmed.startsWith('#')) {
            const headerText = trimmed.replace(/^#+\s*/, '');
            return headerText.length > 100 ? headerText.substring(0, 100) + '...' : headerText;
        }
        return trimmed.length > 100 ? trimmed.substring(0, 100) + '...' : trimmed;
    }
    return '';
}

/** SKILL.md frontmatter 解析结果（Anthropic Agent Skills 规范字段） */
export interface SkillFrontmatter {
    /** 技能名（与目录名一致为准；不一致时调用方以目录名为准） */
    name?: string;
    /** 描述（模型自主调用的匹配依据） */
    description?: string;
    /** 允许的工具白名单（如 'Read, Grep, Bash(git *)'） */
    allowedTools?: string[];
    /** 建议模型（如 'sonnet'） */
    model?: string;
}

/**
 * 解析 SKILL.md 的 YAML frontmatter（最小解析：key: value 行 + description 多行 | 块）。
 * 无 frontmatter 返回 null；字段缺失对应键缺省。不依赖 YAML 库（技能 frontmatter 结构固定）。
 */
export function parseSkillFrontmatter(content: string): SkillFrontmatter | null {
    const lines = content.split('\n');
    if (lines[0]?.trim() !== '---') return null;

    const fm: SkillFrontmatter = {};
    let inBlock = false;          // description: | 多行块
    const blockLines: string[] = [];
    let closed = false;

    for (let i = 1; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();

        if (inBlock) {
            if (trimmed === '---') {
                // frontmatter 结束，块收尾
                inBlock = false;
                closed = true;
                fm.description = blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
                    .replace(/^"|"$/g, '').replace(/^'|'$/g, '');
                break;
            }
            blockLines.push(raw);
            continue;
        }

        if (trimmed === '---') {
            closed = true;
            break;
        }
        if (!trimmed) continue;

        const kv = trimmed.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
        if (!kv) continue;
        const key = kv[1];
        let value = kv[2].trim();

        if (key === 'description' && (value === '|' || value === '>' || value === '|-' || value === '>-')) {
            // 多行块进入
            inBlock = true;
            continue;
        }

        value = value.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

        if (key === 'name' && value) fm.name = value;
        else if (key === 'description' && value) fm.description = value;
        else if (key === 'model' && value) fm.model = value;
        else if (key === 'allowed-tools') {
            const tools = value.split(',').map((t) => t.trim()).filter(Boolean);
            if (tools.length > 0) fm.allowedTools = tools;
        }
    }

    // frontmatter 未闭合（缺 ---）但块内收集到了内容：收尾
    if (inBlock && blockLines.length > 0 && !closed) {
        fm.description = blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
            .replace(/^"|"$/g, '').replace(/^'|'$/g, '');
    }

    if (!closed && Object.keys(fm).length === 0 && !inBlock) return null;
    return fm;
}

/**
 * 根据命令推断 MCP 服务器类型。
 */
export function inferServerType(command?: string): string {
    if (!command) return 'custom';
    if (command.includes('node') || command.includes('npx')) return 'node';
    if (command.includes('python') || command.includes('uvx')) return 'python';
    if (command.includes('docker')) return 'docker';
    return 'custom';
}
