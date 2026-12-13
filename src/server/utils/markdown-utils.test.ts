/**
 * @file markdown-utils 单元测试
 * @description SKILL.md frontmatter 完整解析（对齐 Anthropic Agent Skills 规范）
 */

import {describe, expect, it} from 'vitest';
import {extractDescription, parseSkillFrontmatter} from './markdown-utils.js';

describe('parseSkillFrontmatter', () => {
    it('标准 frontmatter：name/description/allowed-tools/model', () => {
        const md = `---
name: bug-fix-workflow
description: 系统化Bug修复工作流
allowed-tools: Read, Grep, Bash(git *)
model: sonnet
---

# 正文
`;
        const fm = parseSkillFrontmatter(md)!;
        expect(fm.name).toBe('bug-fix-workflow');
        expect(fm.description).toBe('系统化Bug修复工作流');
        expect(fm.allowedTools).toEqual(['Read', 'Grep', 'Bash(git *)']);
        expect(fm.model).toBe('sonnet');
    });

    it('多行 description（| 块）拼接为单行', () => {
        const md = `---
name: multi-line
description: |
  第一行触发条件说明。
  第二行补充细节。
---
正文`;
        const fm = parseSkillFrontmatter(md)!;
        expect(fm.description).toBe('第一行触发条件说明。 第二行补充细节。');
    });

    it('description 带引号时剥掉', () => {
        const md = `---\nname: quoted\ndescription: "带引号的描述"\n---\n`;
        expect(parseSkillFrontmatter(md)!.description).toBe('带引号的描述');
    });

    it('无 frontmatter 返回 null；name 缺省回落 undefined', () => {
        expect(parseSkillFrontmatter('# 无 frontmatter\n正文')).toBeNull();
        const fm = parseSkillFrontmatter('---\ndescription: 只有描述\n---\n')!;
        expect(fm).toBeDefined();
        expect(fm.name).toBeUndefined();
        expect(fm.description).toBe('只有描述');
    });

    it('allowed-tools 单值与空值', () => {
        const single = parseSkillFrontmatter('---\nallowed-tools: Read\n---\n')!;
        expect(single.allowedTools).toEqual(['Read']);
        const empty = parseSkillFrontmatter('---\nallowed-tools: \n---\n')!;
        expect(empty.allowedTools).toBeUndefined();
    });
});

describe('extractDescription（现状回归：frontmatter description 优先）', () => {
    it('frontmatter 的 description 被提取', () => {
        expect(extractDescription('---\nname: x\ndescription: 从这里拿\n---\n正文')).toBe('从这里拿');
    });
});
