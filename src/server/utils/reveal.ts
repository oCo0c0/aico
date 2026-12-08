/**
 * @module reveal
 * @description 在系统文件管理器中显示文件/目录（跨平台）。
 *
 * 原实现内联在 workspace.ts 的 /reveal 路由里，需求列表右键「在文件夹中显示」
 * 也要用（需求存储目录在服务端侧拼路径），抽为共享工具。
 */

import {spawn} from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * 在系统文件管理器中显示文件/目录。
 * Windows：目录直接打开、文件定位选中；macOS：open -R；Linux：xdg-open 父目录。
 * @param target 文件或目录的绝对路径（须已存在）
 * @throws 路径不存在时抛错（调用方转 400/404）
 */
export function revealInFileManager(target: string): void {
    if (!fs.existsSync(target)) {
        throw new Error(`路径不存在: ${target}`);
    }
    const platform = process.platform;
    if (platform === 'win32') {
        const isDir = fs.statSync(target).isDirectory();
        if (isDir) {
            spawn('explorer', [target], {detached: true, stdio: 'ignore'}).unref();
        } else {
            // /select 参数含空格时 explorer 解析怪异：windowsVerbatimArguments + 手工引号
            spawn('explorer', [`/select,"${target}"`], {
                detached: true,
                stdio: 'ignore',
                windowsVerbatimArguments: true,
            }).unref();
        }
    } else if (platform === 'darwin') {
        spawn('open', ['-R', target], {detached: true, stdio: 'ignore'}).unref();
    } else {
        const dir = fs.statSync(target).isDirectory() ? target : path.dirname(target);
        spawn('xdg-open', [dir], {detached: true, stdio: 'ignore'}).unref();
    }
}
