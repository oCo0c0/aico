/**
 * @file SkillsService 单元测试
 * @description 技能扫描/启用禁用（禁用清单持久化到独立 JSON）
 */

import {describe, it, expect, beforeEach, afterEach} from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {SkillsService} from './skills-service.js';

describe('SkillsService 启用/禁用', () => {
    let tempDir: string;
    let commandsDir: string;
    let skillsDir: string;
    let disabledFile: string;
    let service: SkillsService;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-test-'));
        commandsDir = path.join(tempDir, 'commands');
        skillsDir = path.join(tempDir, 'skills');
        disabledFile = path.join(tempDir, 'skills-disabled.json');
        fs.mkdirSync(commandsDir, {recursive: true});
        fs.mkdirSync(path.join(skillsDir, 'alpha-skill'), {recursive: true});
        fs.writeFileSync(path.join(commandsDir, 'quick-cmd.md'), '# quick\n快速命令');
        fs.writeFileSync(path.join(skillsDir, 'alpha-skill', 'SKILL.md'), '---\nname: alpha-skill\ndescription: Alpha 技能\n---\n正文');
        service = new SkillsService(commandsDir, skillsDir, disabledFile);
    });

    afterEach(() => {
        fs.rmSync(tempDir, {recursive: true, force: true});
    });

    it('默认全部启用（enabled: true）', () => {
        const skills = service.list();
        expect(skills.map((s) => s.enabled)).toEqual([true, true]);
    });

    it('setEnabled(false) 后 list 反映禁用态并持久化；setEnabled(true) 恢复', () => {
        service.setEnabled('alpha-skill', false);
        expect(service.list().find((s) => s.name === 'alpha-skill')?.enabled).toBe(false);
        // 持久化：新实例读同一文件
        const fresh = new SkillsService(commandsDir, skillsDir, disabledFile);
        expect(fresh.list().find((s) => s.name === 'alpha-skill')?.enabled).toBe(false);
        // 恢复
        service.setEnabled('alpha-skill', true);
        expect(service.list().find((s) => s.name === 'alpha-skill')?.enabled).toBe(true);
    });

    it('禁用不存在的技能抛错', () => {
        expect(() => service.setEnabled('no-such', false)).toThrow(/not found/i);
    });

    it('禁用清单文件损坏时按空处理（不 crash）', () => {
        fs.writeFileSync(disabledFile, '{broken json', 'utf-8');
        expect(() => service.list()).not.toThrow();
    });
});
