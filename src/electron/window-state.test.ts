/**
 * 主窗口状态持久化单元测试
 *
 * 存储于 Electron userData 目录下的 settings.json（windowState 键）；
 * 非法/缺失/损坏一律回退 null（调用方使用默认尺寸居中）。
 */

import {describe, it, expect, beforeEach, afterAll} from 'vitest';
import {mkdtempSync, rmSync, writeFileSync, readFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';
import {
    loadWindowState,
    saveWindowState,
    isBoundsVisible,
    MIN_WIDTH,
    MIN_HEIGHT,
} from './window-state.js';

let dir: string;
const FULL_HD: {x: number; y: number; width: number; height: number} = {
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
};

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'window-state-test-'));
});

afterAll(() => {
    rmSync(dir, {recursive: true, force: true});
});

describe('loadWindowState', () => {
    it('无配置文件时返回 null', () => {
        expect(loadWindowState(dir)).toBeNull();
    });

    it('损坏 JSON 时返回 null（不抛异常）', () => {
        writeFileSync(join(dir, 'settings.json'), '{not-json');
        expect(loadWindowState(dir)).toBeNull();
    });

    it('字段完整合法时原样返回（含取整）', () => {
        writeFileSync(
            join(dir, 'settings.json'),
            JSON.stringify({windowState: {x: 100.6, y: 50.2, width: 1200, height: 800, maximized: true}}),
        );
        expect(loadWindowState(dir)).toEqual({x: 101, y: 50, width: 1200, height: 800, maximized: true});
    });

    it('缺字段或非有限数字返回 null', () => {
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({windowState: {x: 0, y: 0, width: 1200}}));
        expect(loadWindowState(dir)).toBeNull();
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({windowState: {x: NaN, y: 0, width: 1200, height: 800}}));
        expect(loadWindowState(dir)).toBeNull();
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({windowState: {x: 'a', y: 0, width: 1200, height: 800}}));
        expect(loadWindowState(dir)).toBeNull();
    });

    it('尺寸低于最小约束时钳制到 minWidth/minHeight，位置照常恢复', () => {
        writeFileSync(
            join(dir, 'settings.json'),
            JSON.stringify({windowState: {x: 10, y: 20, width: 400, height: 300, maximized: false}}),
        );
        expect(loadWindowState(dir)).toEqual({x: 10, y: 20, width: MIN_WIDTH, height: MIN_HEIGHT, maximized: false});
    });

    it('maximized 仅接受 true，其余视为 false', () => {
        writeFileSync(
            join(dir, 'settings.json'),
            JSON.stringify({windowState: {x: 0, y: 0, width: 1200, height: 800, maximized: 'yes'}}),
        );
        expect(loadWindowState(dir)?.maximized).toBe(false);
    });
});

describe('saveWindowState', () => {
    it('保存后可读回，且不覆盖同文件其他键（closeBehavior 等）', () => {
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({closeBehavior: 'tray'}));
        saveWindowState(dir, {x: 5, y: 6, width: 1100, height: 700, maximized: false});
        expect(loadWindowState(dir)).toEqual({x: 5, y: 6, width: 1100, height: 700, maximized: false});
        const raw = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
        expect(raw.closeBehavior).toBe('tray');
    });

    it('目标目录不存在时自动创建', () => {
        const nested = join(dir, 'a', 'b');
        saveWindowState(nested, {x: 0, y: 0, width: 1200, height: 800, maximized: true});
        expect(loadWindowState(nested)?.maximized).toBe(true);
    });

    it('二次保存覆盖 windowState 而非追加', () => {
        saveWindowState(dir, {x: 1, y: 2, width: 1200, height: 800, maximized: false});
        saveWindowState(dir, {x: 9, y: 9, width: 1300, height: 900, maximized: true});
        expect(loadWindowState(dir)?.x).toBe(9);
    });
});

describe('isBoundsVisible', () => {
    it('窗口在显示器内返回 true', () => {
        expect(isBoundsVisible({x: 100, y: 100, width: 800, height: 600, maximized: false}, [FULL_HD])).toBe(true);
    });

    it('窗口完全在所有显示器外返回 false（拔掉外接显示器场景）', () => {
        expect(isBoundsVisible({x: 1920, y: 0, width: 800, height: 600, maximized: false}, [FULL_HD])).toBe(false);
        expect(isBoundsVisible({x: -900, y: -500, width: 800, height: 600, maximized: false}, [FULL_HD])).toBe(false);
    });

    it('窗口与显示器部分相交返回 true（贴边摆放）', () => {
        expect(isBoundsVisible({x: 1500, y: 0, width: 800, height: 600, maximized: false}, [FULL_HD])).toBe(true);
    });

    it('多显示器：落在第二块屏上返回 true', () => {
        const dual = [FULL_HD, {x: 1920, y: 0, width: 1920, height: 1080}];
        expect(isBoundsVisible({x: 2500, y: 200, width: 800, height: 600, maximized: false}, dual)).toBe(true);
    });

    it('无显示器（空数组）返回 false', () => {
        expect(isBoundsVisible({x: 0, y: 0, width: 800, height: 600, maximized: false}, [])).toBe(false);
    });
});
