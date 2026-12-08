/**
 * @file agent-execution 路由纯函数单测
 * @description 覆盖 localizeRequirementImages：相对图片 URL → 磁盘绝对路径的改写与安全兜底
 */
import {describe, it, expect, afterAll} from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {localizeRequirementImages, stripParseMarkers} from './agent-execution.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aico-agent-exec-test-'));
const imgDir = path.join(tmpRoot, 'req-001', 'images');
fs.mkdirSync(imgDir, {recursive: true});
fs.writeFileSync(path.join(imgDir, 'a.png'), 'x');
fs.writeFileSync(path.join(imgDir, 'b.jpg'), 'y');

afterAll(() => {
    fs.rmSync(tmpRoot, {recursive: true, force: true});
});

describe('localizeRequirementImages', () => {
    it('已落盘的相对图片 URL 改写为磁盘绝对路径（正斜杠）', () => {
        const src = '看图\n![a.png](/api/requirements/images/req-001/a.png)\n完';
        const {text, count} = localizeRequirementImages(src, tmpRoot);
        expect(count).toBe(1);
        const expected = path.join(imgDir, 'a.png').replace(/\\/g, '/');
        expect(text).toContain(`![a.png](${expected})`);
        expect(text).not.toContain('/api/requirements/images');
    });

    it('多张图片混合存在与缺失，只改写存在的', () => {
        const src = '![a.png](/api/requirements/images/req-001/a.png) 中间 ![missing.png](/api/requirements/images/req-001/missing.png) 尾 ![b.jpg](/api/requirements/images/req-001/b.jpg)';
        const {text, count} = localizeRequirementImages(src, tmpRoot);
        expect(count).toBe(2);
        expect(text).toContain('![missing.png](/api/requirements/images/req-001/missing.png)');
        expect(text).toContain(`![b.jpg](${path.join(imgDir, 'b.jpg').replace(/\\/g, '/')})`);
    });

    it('路径穿越段（..）不改写', () => {
        const src = '![x](/api/requirements/images/../secret/a.png)';
        const {text, count} = localizeRequirementImages(src, tmpRoot);
        expect(count).toBe(0);
        expect(text).toBe(src);
    });

    it('无图片引用的文本原样返回', () => {
        const src = '# 纯文本需求\n- 无图';
        const {text, count} = localizeRequirementImages(src, tmpRoot);
        expect(count).toBe(0);
        expect(text).toBe(src);
    });

    it('相对 URL 与绝对盘符路径（已改写过）不二次处理', () => {
        const abs = path.join(imgDir, 'a.png').replace(/\\/g, '/');
        const src = `![a.png](${abs})`;
        const {text, count} = localizeRequirementImages(src, tmpRoot);
        expect(count).toBe(0);
        expect(text).toBe(src);
    });
});

describe('stripParseMarkers', () => {
    it('剥掉开/闭标记，保留块内标题与正文', () => {
        const src = [
            '前文',
            '<!--adw-parse:table.xlsx-->',
            '**【table.xlsx 解析结果】**（pipeline · 2026-11-26 10:00）',
            '',
            '| a | b |',
            '<!--/adw-parse:table.xlsx-->',
            '后文',
        ].join('\n');
        const out = stripParseMarkers(src);
        expect(out).not.toContain('<!--adw-parse');
        expect(out).not.toContain('<!--/adw-parse');
        expect(out).toContain('【table.xlsx 解析结果】');
        expect(out).toContain('| a | b |');
        expect(out).toContain('前文');
        expect(out).toContain('后文');
    });

    it('无标记的文本原样返回', () => {
        const src = '# 需求\n正常内容 <!-- 普通注释 --> 保持';
        expect(stripParseMarkers(src)).toBe(src);
    });
});
