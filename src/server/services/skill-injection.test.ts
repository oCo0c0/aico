/**
 * @file skill-injection 单元测试
 * @description 技能手势注入 + 渐进披露目录（对齐 Anthropic Agent Skills 规范）
 */

import {describe, expect, it} from 'vitest';
import {invokedSkillNames, renderSkillCatalog} from './skill-injection.js';
import type {ExternalSkill} from './command-registry-service.js';

describe('invokedSkillNames（手势识别）', () => {
    it('行首/空白后的 /name 被识别，多行去重保序', () => {
        const text = '请 /bug-fix-workflow 处理\n再跑 /executing-plans\n重复 /bug-fix-workflow 无效';
        expect(invokedSkillNames(text)).toEqual(['bug-fix-workflow', 'executing-plans']);
    });

    it('句中紧贴文字的 /name 不算手势（如 URL 路径）', () => {
        expect(invokedSkillNames('see https://x.com/a/b')).toEqual([]);
    });
});

describe('renderSkillCatalog（渐进披露目录）', () => {
    const skills: ExternalSkill[] = [
        {name: 'bug-fix-workflow', description: '系统化Bug修复工作流', filePath: 'D:/skills/bug-fix-workflow/SKILL.md', source: 'builtin'},
        {name: 'task-breakdown', description: '任务拆分工时评估', filePath: 'D:/skills/task-breakdown/SKILL.md', source: 'claude'},
    ];

    it('渲染 name + description + SKILL.md 路径清单', () => {
        const catalog = renderSkillCatalog(skills);
        expect(catalog).toContain('## 可用技能');
        expect(catalog).toContain('**bug-fix-workflow**');
        expect(catalog).toContain('系统化Bug修复工作流');
        expect(catalog).toContain('D:/skills/bug-fix-workflow/SKILL.md');
        expect(catalog).toContain('**task-breakdown**');
    });

    it('包含自主调用引导（读 SKILL.md 全文）与显式 /name 说明', () => {
        const catalog = renderSkillCatalog(skills);
        expect(catalog).toContain('SKILL.md 全文');
        expect(catalog).toContain('/技能名');
    });

    it('空列表返回空串（不注入空段）', () => {
        expect(renderSkillCatalog([])).toBe('');
    });

    it('description 缺失时用占位（不渲染空描述行）', () => {
        const catalog = renderSkillCatalog([
            {name: 'no-desc', description: '', filePath: 'D:/x/SKILL.md', source: 'manual'},
        ]);
        expect(catalog).toContain('**no-desc**');
        expect(catalog).toContain('(无描述)');
    });
});
