/**
 * @file workspace-service.test.ts
 * @description WorkspaceService（工作空间服务）的单元测试文件
 *
 * 本测试文件覆盖了 WorkspaceService 的核心功能，包括：
 * - 目录浏览：列出指定路径下的文件和子目录条目
 * - 路径验证：检查路径是否存在、是否为目录
 * - 工作空间历史记录管理：添加、去重、排序和数量限制
 *
 * 测试策略：使用临时目录模拟文件系统环境，每个测试用例前后自动创建/清理临时目录，
 * 确保测试之间完全隔离且不污染真实文件系统。
 */

import {describe, it, expect, beforeEach, afterEach} from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {WorkspaceService} from './workspace-service.js';

describe('WorkspaceService', () => {
    let tempDir: string;
    let configDir: string;
    let service: WorkspaceService;

    // 每个测试用例执行前：创建临时工作空间目录和配置目录，并初始化服务实例
    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-test-'));
        configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-config-'));
        // 使用独立的配置目录，避免历史记录测试受外部影响
        service = new WorkspaceService(configDir);
    });

    // 每个测试用例执行后：递归删除所有临时目录，释放系统资源
    afterEach(() => {
        fs.rmSync(tempDir, {recursive: true, force: true});
        fs.rmSync(configDir, {recursive: true, force: true});
    });

    describe('browse', () => {
        /**
         * 验证目录浏览功能：
         * - 应返回目录下的所有条目（文件和子目录）
         * - 文件条目的 isDirectory 应为 false，size 应反映文件大小
         * - 目录条目的 isDirectory 应为 true
         */
        it('returns directory entries', () => {
            // 创建一个文件和一个子目录
            fs.writeFileSync(path.join(tempDir, 'file.txt'), 'hello');
            fs.mkdirSync(path.join(tempDir, 'subdir'));

            const entries = service.browse(tempDir);
            expect(entries.length).toBe(2);

            // 验证文件条目的属性
            const file = entries.find(e => e.name === 'file.txt');
            expect(file).toBeDefined();
            expect(file!.isDirectory).toBe(false);
            expect(file!.size).toBe(5); // "hello" 的字节长度

            // 验证目录条目的属性
            const dir = entries.find(e => e.name === 'subdir');
            expect(dir).toBeDefined();
            expect(dir!.isDirectory).toBe(true);
        });

        /** 当浏览的路径不存在时，应抛出 "does not exist" 异常 */
        it('throws for non-existent path', () => {
            expect(() => service.browse('/nonexistent/path/xyz')).toThrow('does not exist');
        });

        /**
         * 当传入的路径是文件而非目录时，应抛出 "not a directory" 异常
         * 浏览操作仅支持目录路径
         */
        it('throws for file path (not directory)', () => {
            const filePath = path.join(tempDir, 'file.txt');
            fs.writeFileSync(filePath, 'content');
            expect(() => service.browse(filePath)).toThrow('not a directory');
        });
    });

    describe('validate', () => {
        /**
         * 验证正常目录路径的校验结果：
         * 可访问的目录应返回 valid: true，error 为 undefined
         */
        it('returns valid for accessible directory', () => {
            const result = service.validate(tempDir);
            expect(result.valid).toBe(true);
            expect(result.error).toBeUndefined();
        });

        /** 当路径不存在时，校验应返回 valid: false，错误信息包含 "does not exist" */
        it('returns invalid for non-existent path', () => {
            const result = service.validate('/nonexistent/path/xyz');
            expect(result.valid).toBe(false);
            expect(result.error).toContain('does not exist');
        });

        /**
         * 当路径指向文件而非目录时，校验应返回 valid: false，
         * 错误信息包含 "not a directory"
         */
        it('returns invalid for file path', () => {
            const filePath = path.join(tempDir, 'file.txt');
            fs.writeFileSync(filePath, 'content');
            const result = service.validate(filePath);
            expect(result.valid).toBe(false);
            expect(result.error).toContain('not a directory');
        });
    });

    describe('workspace history', () => {
        /** 当没有历史记录时，getHistory 应返回空数组 */
        it('returns empty array when no history exists', () => {
            expect(service.getHistory()).toEqual([]);
        });

        /**
         * 验证添加工作空间到历史记录：
         * 添加后应能在历史记录中找到对应的绝对路径
         */
        it('adds workspace to history', () => {
            service.addToHistory(tempDir);
            const history = service.getHistory();
            expect(history).toContain(path.resolve(tempDir));
        });

        /**
         * 验证历史记录去重逻辑：
         * 重复添加已存在的工作空间时，应将其移动到列表最前面，
         * 而非创建重复条目。最终列表长度应为 2。
         */
        it('deduplicates entries (moves to front)', () => {
            const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ws1-'));
            const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ws2-'));

            service.addToHistory(dir1);
            service.addToHistory(dir2);
            service.addToHistory(dir1); // 重复添加 dir1，应被移到最前面

            const history = service.getHistory();
            // dir1 应被提升到首位
            expect(history[0]).toBe(path.resolve(dir1));
            expect(history[1]).toBe(path.resolve(dir2));
            // 不应有重复条目
            expect(history.length).toBe(2);

            // 清理测试创建的临时目录
            fs.rmSync(dir1, {recursive: true, force: true});
            fs.rmSync(dir2, {recursive: true, force: true});
        });

        /**
         * 验证历史记录数量上限：
         * 最多保留 10 条记录，超出部分应自动淘汰最早的记录。
         * 创建 15 个目录后，列表长度应为 10，且最新的记录排在最前面。
         */
        it('limits history to 10 entries', () => {
            const dirs: string[] = [];
            for (let i = 0; i < 15; i++) {
                const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ws${i}-`));
                dirs.push(dir);
                service.addToHistory(dir);
            }

            const history = service.getHistory();
            expect(history.length).toBe(10);
            // 最新添加的目录（第15个）应排在第一位
            expect(history[0]).toBe(path.resolve(dirs[14]));

            // 清理所有测试创建的临时目录
            for (const dir of dirs) {
                fs.rmSync(dir, {recursive: true, force: true});
            }
        });

        /**
         * 验证历史记录排序规则：
         * 最近添加的工作空间应排在列表最前面（后进先出顺序）
         */
        it('most recent entry is first', () => {
            const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ws1-'));
            const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ws2-'));

            service.addToHistory(dir1);
            service.addToHistory(dir2);

            const history = service.getHistory();
            // 后添加的 dir2 应排在最前面
            expect(history[0]).toBe(path.resolve(dir2));

            // 清理测试创建的临时目录
            fs.rmSync(dir1, {recursive: true, force: true});
            fs.rmSync(dir2, {recursive: true, force: true});
        });
    });

    describe('git pull / push / branch-create（IDEA 式分支操作）', () => {
        let workDir: string;   // 工作区（clone 自 bare remote）
        let bareDir: string;   // 本地 bare 仓库充当远端

        /** 在工作区执行 git 命令（测试辅助；参数含空格自动加引号；失败抛出含 stderr 的错误） */
        const git = (args: string[], cwd: string = workDir): string => {
            const {execSync} = require('child_process');
            const quoted = args.map((a) => (/^[A-Za-z0-9@{}./_-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`));
            try {
                return execSync(`git ${quoted.join(' ')}`, {cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});
            } catch (e) {
                const err = e as {stderr?: Buffer; stdout?: Buffer; message?: string};
                throw new Error(`git ${args.join(' ')} failed: ${err.stderr?.toString() || err.message}`);
            }
        };

        beforeEach(() => {
            workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-git-work-'));
            bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-git-remote-'));
            // bare 远端：init --bare
            git(['init', '--bare', '--initial-branch=main', '.'], bareDir);
            // 工作区：clone 远端（空仓库警告可忽略）+ 首个提交
            git(['clone', bareDir, '.'], workDir);
            git(['config', 'user.email', 'test@test.com'], workDir);
            git(['config', 'user.name', 'test'], workDir);
            fs.writeFileSync(path.join(workDir, 'a.txt'), 'hello');
            git(['add', 'a.txt']);
            git(['commit', '-m', 'init']);
            git(['push', '-u', 'origin', 'main']);
        });

        afterEach(() => {
            fs.rmSync(workDir, {recursive: true, force: true});
            fs.rmSync(bareDir, {recursive: true, force: true});
        });

        it('push：推送本地提交到远端成功', async () => {
            fs.writeFileSync(path.join(workDir, 'b.txt'), 'new');
            git(['add', 'b.txt']);
            git(['commit', '-m', 'second']);

            const result = await service.gitPush(workDir);
            expect(result.success).toBe(true);
        });

        it('pull：远端有新提交时拉取成功；无新提交时提示已是最新', async () => {
            // 模拟远端新提交：另一个 clone 改文件推送
            const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-git-other-'));
            git(['clone', bareDir, '.'], otherDir);
            git(['config', 'user.email', 'o@t.com'], otherDir);
            git(['config', 'user.name', 'other'], otherDir);
            fs.writeFileSync(path.join(otherDir, 'c.txt'), 'remote');
            git(['add', 'c.txt'], otherDir);
            git(['commit', '-m', 'remote commit'], otherDir);
            git(['push'], otherDir);
            fs.rmSync(otherDir, {recursive: true, force: true});

            const result = await service.gitPull(workDir);
            expect(result.success).toBe(true);
            expect(fs.existsSync(path.join(workDir, 'c.txt'))).toBe(true);

            // 再 pull 一次：无新提交
            const again = await service.gitPull(workDir);
            expect(again.success).toBe(true);
            expect(again.message).toContain('最新');
        });

        it('pull 冲突：本地与远端改同一文件时返回冲突文件列表', async () => {
            // 远端改 a.txt
            const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-git-other2-'));
            git(['clone', bareDir, '.'], otherDir);
            git(['config', 'user.email', 'o@t.com'], otherDir);
            git(['config', 'user.name', 'other'], otherDir);
            fs.writeFileSync(path.join(otherDir, 'a.txt'), 'remote version');
            git(['add', 'a.txt'], otherDir);
            git(['commit', '-m', 'remote edit'], otherDir);
            git(['push'], otherDir);
            fs.rmSync(otherDir, {recursive: true, force: true});
            // 本地改同一文件并提交
            fs.writeFileSync(path.join(workDir, 'a.txt'), 'local version');
            git(['add', 'a.txt']);
            git(['commit', '-m', 'local edit']);

            const result = await service.gitPull(workDir);
            expect(result.success).toBe(false);
            expect(result.conflicts).toContain('a.txt');
            // 服务端已 merge --abort 回滚冲突现场；测试清理兜底（无 merge 时容忍失败）
            try { git(['merge', '--abort']); } catch { /* 已回滚 */ }
        });

        it('branch-create：创建并切换到新分支', async () => {
            const result = await service.gitBranchCreate(workDir, 'feature/new-thing');
            expect(result.success).toBe(true);
            expect(result.branch).toBe('feature/new-thing');
            // 当前分支已切换
            const branches = await service.gitBranchList(workDir);
            expect(branches.current).toBe('feature/new-thing');
        });

        it('branch-create：非法分支名拒绝（防注入/防坏 ref）', async () => {
            await expect(service.gitBranchCreate(workDir, 'bad..name')).rejects.toThrow();
            await expect(service.gitBranchCreate(workDir, 'a b')).rejects.toThrow();
        });

        it('branch-create：可指定基准分支（本地/远程 ref），base 不存在报错', async () => {
            // 建 base 分支：main 上加一个文件，切回 main
            git(['checkout', '-b', 'sit'], workDir);
            fs.writeFileSync(path.join(workDir, 'sit-file.txt'), 'sit config');
            git(['add', 'sit-file.txt'], workDir);
            git(['commit', '-m', 'sit config'], workDir);
            git(['checkout', 'main'], workDir);

            // 从本地 sit 分支创建 → 新分支含 sit 的文件
            const fromLocal = await service.gitBranchCreate(workDir, 'feat/from-sit', true, 'sit');
            expect(fromLocal.success).toBe(true);
            expect(fs.existsSync(path.join(workDir, 'sit-file.txt'))).toBe(true);
            const branches = await service.gitBranchList(workDir);
            expect(branches.current).toBe('feat/from-sit');

            // 从远程 ref（origin/main）创建：先 fetch
            git(['fetch', 'origin'], workDir);
            const fromRemote = await service.gitBranchCreate(workDir, 'feat/from-origin-main', true, 'origin/main');
            expect(fromRemote.success).toBe(true);

            // base 不存在 → 报错
            await expect(service.gitBranchCreate(workDir, 'feat/x', true, 'no-such-base')).rejects.toThrow(/不存在/);
        });

        it('branchList includeRemote：含远程分支（去 origin/ 前缀、去 HEAD、本地同名不重复）', async () => {
            // 远端推一个 feature 分支（other clone）
            const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-git-br-'));
            git(['clone', bareDir, '.'], otherDir);
            git(['config', 'user.email', 'o@t.com'], otherDir);
            git(['config', 'user.name', 'other'], otherDir);
            git(['checkout', '-b', 'feature/remote-only'], otherDir);
            fs.writeFileSync(path.join(otherDir, 'r.md'), 'x');
            git(['add', 'r.md'], otherDir);
            git(['commit', '-m', 'remote branch commit'], otherDir);
            git(['push', '-u', 'origin', 'feature/remote-only'], otherDir);
            fs.rmSync(otherDir, {recursive: true, force: true});

            const withRemote = await service.gitBranchList(workDir, {includeRemote: true});
            const names = withRemote.branches.map((b) => b.name);
            expect(names).toContain('main');
            expect(names).toContain('feature/remote-only'); // 去了 origin/ 前缀
            const remoteBranch = withRemote.branches.find((b) => b.name === 'feature/remote-only')!;
            expect(remoteBranch.remote).toBe(true);
            expect(remoteBranch.remoteRef).toBe('origin/feature/remote-only');
            // 本地同名不重复、无 HEAD 指针
            expect(names.filter((n) => n === 'main')).toHaveLength(1);
            expect(names.some((n) => n.includes('HEAD'))).toBe(false);

            // 不带 includeRemote：仅本地
            const localOnly = await service.gitBranchList(workDir);
            expect(localOnly.branches.some((b) => b.remote)).toBe(false);
        });
    });

    describe('git checkout 冲突链路（execGit exit-1 假成功修复）', () => {
        let workDir: string;

        /** 在工作区执行 git（失败抛含 stderr 的错误） */
        const git = (args: string[], cwd: string = workDir): string => {
            const {execSync} = require('child_process');
            const quoted = args.map((a) => (/^[A-Za-z0-9@{}./_-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`));
            try {
                return execSync(`git ${quoted.join(' ')}`, {cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});
            } catch (e) {
                const err = e as {stderr?: Buffer; message?: string};
                throw new Error(`git ${args.join(' ')} failed: ${err.stderr?.toString() || err.message}`);
            }
        };

        /** 构造：main + side 两分支，side 改 f.txt + 新增 new.txt；工作区在 main */
        const setup = (): void => {
            workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-git-co-'));
            git(['init', '-q', '-b', 'main']);
            git(['config', 'user.email', 't@t.com']);
            git(['config', 'user.name', 't']);
            fs.writeFileSync(path.join(workDir, 'f.txt'), 'base');
            git(['add', 'f.txt']);
            git(['commit', '-m', 'base']);
            git(['checkout', '-q', '-b', 'side']);
            fs.writeFileSync(path.join(workDir, 'f.txt'), 'side-edit');
            fs.writeFileSync(path.join(workDir, 'new.txt'), 'side-new');
            git(['add', '.']);
            git(['commit', '-m', 'side edits f.txt + adds new.txt']);
            git(['checkout', '-q', 'main']);
        };

        afterEach(() => {
            if (workDir) fs.rmSync(workDir, {recursive: true, force: true});
        });

        it('checkout 失败（tracked 挡路）：success=false + conflicts 精确列挡路文件（旧代码假成功）', async () => {
            setup();
            // 工作区改 f.txt 同一行（不可 carry）
            fs.writeFileSync(path.join(workDir, 'f.txt'), 'main-local-edit');

            const result = await service.gitCheckout(workDir, 'side');
            // 旧缺陷：exit 1 被 execGit 吞掉 → success:true 但分支未切
            expect(result.success).toBe(false);
            expect(result.conflicts).toContain('f.txt');
            // 分支应仍在 main（切换真实失败）
            expect(git(['branch', '--show-current']).trim()).toBe('main');
        });

        it('checkout 失败（untracked 挡路）：conflicts 列出挡路的 untracked 文件（弹冲突弹层而非笼统报错）', async () => {
            setup();
            // 仅制造 untracked 挡路（无 tracked 修改）
            fs.writeFileSync(path.join(workDir, 'new.txt'), 'blocking');

            const result = await service.gitCheckout(workDir, 'side');
            expect(result.success).toBe(false);
            expect(result.conflicts).toContain('new.txt');
        });

        it('Stash & Switch 链路：stash 含 untracked（-u）→ 挡路全收走 → checkout 成功', async () => {
            setup();
            fs.writeFileSync(path.join(workDir, 'f.txt'), 'main-local-edit');
            fs.writeFileSync(path.join(workDir, 'new.txt'), 'blocking');

            const stash = await service.gitStash(workDir, 'auto-stash before side');
            expect(stash.success).toBe(true);
            const checkout = await service.gitCheckout(workDir, 'side');
            // 旧缺陷：stash 默认不含 untracked → new.txt 仍挡路 → checkout 假成功（分支未切）
            expect(checkout.success).toBe(true);
            expect(git(['branch', '--show-current']).trim()).toBe('side');
            // untracked 也进了 stash（可恢复，不丢失）：切回 main 后 pop 能找回
            //（注：stash show --name-only 不含 untracked 部分，它存于 stash^3，故用 pop 验证）
            git(['checkout', '-q', 'main']);
            git(['stash', 'pop']);
            expect(fs.existsSync(path.join(workDir, 'new.txt'))).toBe(true);
            expect(fs.readFileSync(path.join(workDir, 'f.txt'), 'utf8')).toContain('main-local-edit');
        });

        it('Discard & Switch 链路：checkout -f 越过 tracked+untracked 挡路', async () => {
            setup();
            fs.writeFileSync(path.join(workDir, 'f.txt'), 'main-local-edit');
            fs.writeFileSync(path.join(workDir, 'new.txt'), 'blocking');

            const result = await service.gitCheckoutForce(workDir, 'side');
            expect(result.success).toBe(true);
            expect(git(['branch', '--show-current']).trim()).toBe('side');
            // -f 对齐目标分支：挡路内容被覆盖
            expect(fs.readFileSync(path.join(workDir, 'new.txt'), 'utf8')).toBe('side-new');
        });

        it('merge 冲突：exit 1 落入 catch，CONFLICT（stdout）解析出冲突列表（旧代码假成功）', async () => {
            setup();
            // main 与 side 都改了 f.txt（制造 merge 冲突）
            fs.writeFileSync(path.join(workDir, 'f.txt'), 'main-edit');
            git(['commit', '-am', 'main edits f.txt']);

            const result = await service.gitMergeBranch(workDir, 'side');
            // 旧缺陷：merge 冲突 exit 1 被吞 → success:true 且拿不到冲突列表
            expect(result.success).toBe(false);
            expect(result.conflicts).toContain('f.txt');
            // 收尾：abort 恢复现场，避免影响后续用例
            git(['merge', '--abort']);
        });

        it('diff 仍正常：有差异时 exit 1 经 allowExitOne 返回 diff 文本', async () => {
            setup();
            fs.writeFileSync(path.join(workDir, 'f.txt'), 'main-local-edit');

            const result = await service.gitDiff(workDir, 'f.txt');
            expect(result.additions + result.deletions).toBeGreaterThan(0);
        });
    });

});
