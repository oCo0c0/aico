[根目录](../../CLAUDE.md) > [src](./..) > **electron**

# Electron 模块（桌面版）

## 模块职责

桌面应用壳层：Electron 主进程管理窗口与生命周期，把既有 Node 服务端作为独立子进程启动，前端复用 SPA（生产=服务端静态页，开发=Vite dev server）。实施计划见 `docs/plans/2026-09-10-desktop-electron.md`。

## 文件清单

| 文件 | 说明 |
|------|------|
| `main.ts` | Electron 主进程：单实例锁、PATH 修复、服务端子进程管理（`ELECTRON_RUN_AS_NODE`）、HTTP 就绪探测、窗口创建、托盘与关闭行为、退出级联清理 |
| `server-bootstrap.ts` | 服务端引导（以纯 Node 模式运行）：删除 `ELECTRON_RUN_AS_NODE` 防泄漏给孙进程；开发走 tsx 源码，生产加载 `dist/cli` |
| `fix-path.ts` | GUI 启动 PATH 修复：登录 shell 提取（带标记解析）+ 兜底目录合并；win32 no-op |
| `fix-path.test.ts` | `extractShellPath` / `mergePath` 纯函数单测 |
| `titlebar-theme.ts`(+test) | 窗口控制按钮覆盖层配色（明暗两套），IPC 运行时切换 |
| `tray-settings.ts`(+test) | 关闭行为设置（ask/tray/quit）持久化到 userData/settings.json |
| `window-state.ts`(+test) | 主窗口状态记忆（bounds + 最大化标记）持久化到 userData/settings.json 的 windowState 键；含多显示器可见性校验（拔掉外接屏后位置回退居中，尺寸仍恢复） |
| `updater.ts` | 桌面版自动更新：electron-updater 接线（启动静默检查 + 6h 轮询 + 自动下载 + 退出安装兜底），IPC `adw:update-check`/`adw:update-install`，状态经 `adw:update-state` 推给渲染层 |
| `update-support.ts`(+test) | 更新支持性纯函数判定（win NSIS/linux AppImage 才启用；portable/未签名 mac/开发模式排除）+ `UpdateState` 状态契约 + 错误消息归一化 |
| `preload.ts` | contextBridge 桥：主题 → 主进程 IPC；更新状态订阅/手动检查/安装 |

## 启动流程（生产）

1. `app.requestSingleInstanceLock()` 单实例
2. `fixPath()` —— 必须先于任何子进程派生（子进程继承主进程环境）
3. `findAvailablePort()` 选端口（开发模式固定 3000，对齐 Vite 代理）
4. `spawn(process.execPath, [dist-electron/electron/server-bootstrap.js], {env: {ELECTRON_RUN_AS_NODE:'1', ADW_PORT}})` —— 生产日志重定向 `~/.aico/logs/desktop-server.log`
5. HTTP 轮询 `127.0.0.1:port` 就绪后 `loadURL`
6. 退出：`will-quit` → `serverProc.kill()`（POSIX 触发服务端既有 SIGTERM 优雅清理；Windows 为强杀，已知限制）

## 编译与构建

- 编译：`tsconfig.electron.json`（CommonJS → `dist-electron/`，含 `src/cli/port-finder.ts`）
- 命令：`pnpm build:electron`；开发：`pnpm dev:desktop`；打包：`pnpm dist:win|mac|linux`（electron-builder，配置 `electron-builder.yml`，产物 `release/`）
- `package.json` 的 `main` 指向 `dist-electron/electron/main.js`（Electron 入口；npm 包以 `bin: adw` 消费不受影响）

## 关键约束

- **`asar: false`**（electron-builder.yml）——`resources/pi-extensions` 等需被孙进程（pi RPC 子进程、系统 node 运行的 bridge）按真实文件路径读取；electron-builder 锁 24.x 避免 v26 收集器在 CI 触发 EMFILE
- **ADW_PORT 环境变量**（`src/cli/port-finder.ts` 的 `resolvePreferredPort`）保证主进程选的端口与子进程监听端口一致
- **不内嵌 AI 引擎 CLI**（claude/codex/pi），沿用 Provider 运行时自动检测
- macOS/Linux GUI 启动无 shell PATH —— `fix-path.ts` 是所有 CLI 子进程能被找到的前提

## 变更记录 (Changelog)

| 日期 | 操作 | 说明 |
|------|------|------|
| 2026-12-09 | 修复 | **自动更新失败完整定案（12-08 复盘的结论被推翻修正）**：12-08 曾认为「手动运行安装包能通过」，实机静默复现 + 读 electron-builder 模板源码（installUtil.nsh uninstallOldVersion）推翻——**旧卸载器被无条件传 `--updated`**（模板注释原话 "always pass --updated flag"），即手动安装与自动更新走同一条路：更新流程调用【已安装版本内嵌的旧卸载器】→ 2.6.0 旧卸载器 atomicRMDir 超长路径 Rename 必败 → 重试 5 轮 → 弹「无法关闭应用程序」（MB_RETRYCANCEL，点重试也没用）。进程树实锤：setup.exe(/S --updated) → old-uninstaller.exe(--updated) 磨 5 分钟不退。customRemoveFiles 修复只编译进新卸载器，对存量旧卸载器无效。**修复：customInit 预删旧安装目录 node_modules**（RMDir /r 支持超长路径；目录取自注册表 InstallLocation，空则从 UninstallString 剥引号取父目录——手写 NSIS 扫描，模板宏 GetInQuotes 因 include 顺序不可用，首版编译失败教训）；旧卸载器只剩浅路径文件 Rename 不超限，更新流程走通；全新安装无旧注册表项时 no-op。实机处置本机：手动静默卸载 2.6.0（无 --updated 走普通 RMDir 成功）→ 全新装 2.6.1（注意装到了默认目录 %LOCALAPPDATA%\Programs\aico，非原 D:\apply\aico——注册表清空后静默安装不知道自定义路径）。修复自 2.6.2 起 2.6.0/2.6.1 存量自动更新可走通 |
| 2026-12-08 | 修复 | **安装报「无法关闭应用程序 Aico」（用户已"提前关闭"仍弹窗，实机截图）**：排查结论——安装器进程检测按映像名匹配 aico.exe，而三类场景会有存活进程：① 托盘实例（关闭行为 ask 弹框**默认项是「最小化到托盘」**，点 X 后回车即进托盘，窗口消失看似已关、主进程/服务端/孙进程全家存活；安装版 userData 无 settings.json 证实用户未改过设置）；② 孤儿孙进程（15:19 会话服务端日志无 "Shutting down..."，退出握手未走成被 5s 强杀时 bridge/pi/MCP 孙进程孤儿化，同为 aico.exe）；③ 历史残留。修复：installer.nsh 新增 **customInit/customUnInit 宏**（安装/卸载器 .onInit 早于进程检测）`taskkill /F /T /IM aico.exe` 自动结束全部 Aico 进程（对齐 VS Code 安装器行为），与更新路径 updater.ts beforeInstall 的 taskkill 形成双保险；无匹配进程静默失败不影响流程。（当时认为弹窗点「尝试再次启动」可通过——该按钮对进程占用场景有效，但对 12-09 定案的旧卸载器 atomicRMDir 场景无效） |
| 2026-12-08 | 复盘 | **v2.6.0→v2.6.1 应用内升级必败（用户报告「程序被占用」，360 信任无效）**：`build/installer.nsh`（11-26 NSIS atomicRMDir 修复）当时只存在于本地工作区**从未提交**——本地 dist:win 实机验证能拾取未跟踪文件所以通过，CI 干净构建拿不到 → **v2.6.0 CI 产物内嵌的仍是坏逻辑旧卸载器**；应用内升级运行的是已安装版本（2.6.0）的卸载器 → 逐文件 Rename 超 MAX_PATH → 「无法关闭」。installer.nsh 首次入库即 v2.6.1（bc21ae5）。（「手动运行安装包可绕过」的判断有误，见 12-09 行修正。）**教训：构建产物相关的修复，必须确认文件已入库再发版——本地工作区验证通过 ≠ CI 产物包含** |
| 2026-12-08 | 修复 | **窗口大小/位置不记忆（每次启动回到默认 1440×900 居中）**：createWindow 硬编码尺寸、全模块无状态持久化。新增 `window-state.ts`（windowState 键与 closeBehavior 同文件合并写；字段校验 + 最小尺寸钳制 + isBoundsVisible 多显示器可见性纯函数），main.ts 接线：启动按保存 bounds 建窗（位置不可见回退居中、尺寸仍恢复）、`ready-to-show` 先 maximize 再 show（防先正常尺寸再闪最大化的跳动）；resize/move/maximize/unmaximize 防抖 500ms 落盘（Windows 拖动高频触发避免写盘风暴），close 时立即 flush 且置于 quitting 判断之前（托盘退出/更新安装路径同样保存）。**关键细节：存 `getNormalBounds()` 而非 `getBounds()`**——最大化状态下 getBounds 是全屏矩形，直接存会把「最大化」烘焙成占满屏幕的普通窗口（还原按钮行为错误）；正常矩形与 maximized 标记分开存，恢复时先按正常矩形建窗再 maximize。14 项单测 |
| 2026-11-26 | 修复 | **自动更新三层根因定位与修复（本机全程实机复现）**：① **升级安装必败的根因：NSIS atomicRMDir 超长路径**——electron-builder 更新模式下，旧版卸载器把 $INSTDIR 逐文件 Rename 到安装器临时目录（uninstaller.nsh 的 atomicRMDir，仅 --updated 时启用）；NSIS Rename 不带 \?\ 前缀受 MAX_PATH 260 限制，本应用 node_modules（@aws-sdk/@smithy 深层嵌套）安装目录内最深路径 ~238 字符 + 临时目录前缀（<TEMP>/nsXXXXX.tmp/old-install/ ≈39 字符）≈277 > 260 → Rename 必败 → 卸载器 Abort 非零 → 安装器重试 5 次 → 弹「无法关闭，请手动关闭后重试」。完美解释「卸载后重装可以、升级必败」（手动卸载无 --updated 标记走普通 RMDir /r 不重命名）。修复：新增 build/installer.nsh 官方扩展点 customRemoveFiles 宏，改普通 RMDir /r $INSTDIR（放弃回滚换可用性）；注意旧卸载器是坏逻辑烤死的——修复自本版起生效，从更早版本升级须先卸载一次；② **应用内更新必败：quitAndInstall(false,true) → (true,true)**——辅助式安装器（oneClick:false）的「安装选项」页（PAGE_INSTALL_MODE）是更新模式下唯一不自动跳过的页面，非静默卡向导等手点（实机复现 2 分钟零进展）；且模板仅 Silent && isForceRun 才装完自启；③ beforeInstall taskkill 前先置 quitting=true（spawnServer exit 监听误弹「后端进程异常退出」模态框阻塞退出的竞态）。误诊记录：曾怀疑 360 终端安全拦截（事件日志确有 setup.exe 堆损坏崩溃 ×2 与一次挂起，可能是环境噪音但非主因——同卷 TEMP 下仍失败、文件锁全空闲，最终由路径长度证据定案） |
| 2026-11-24 | 修复 | **更新安装弹「Aico 无法关闭，请手动关闭」**：`quitAndInstall()` 是先拉起 NSIS 安装器再退出应用，而 `will-quit` 的服务端优雅关闭握手（IPC shutdown + 5s 超时兜底）慢于安装器的存活进程检测；且服务端子进程与 pi RPC 孙进程都以 `ELECTRON_RUN_AS_NODE` 跑在 aico.exe 上——对 NSIS 而言全是「Aico 在运行」。修复：`setupUpdater` 新增 `beforeInstall` 回调，「立即安装」时先 `taskkill /F /T /PID` 整棵服务端进程树（同步执行保证先于安装器检测，/T 连带 bridge/MCP/pi 孙进程），`serverProc` 置空后 `will-quit` 即时返回，应用毫秒级退出；`quitAndInstall(false, true)` 装完自启。正常退出路径（关窗/托盘退出）的优雅握手不受影响 |
| 2026-11-23 | 新增 | **桌面版自动更新**：新增 `updater.ts`（electron-updater 接线：启动 10s 后静默检查 + 每 6h 轮询、`autoDownload`+`autoInstallOnAppQuit`、事件流转成 `UpdateState` 经 `adw:update-state` 推主窗口；IPC 手动检查/立即安装，install 仅 downloaded 态响应，quitAndInstall 走 will-quit 级联清理）与 `update-support.ts`（纯函数判定启用环境 + 状态契约 + 7 项单测；portable/未签名 mac/dev no-op）；main.ts 窗口创建后 `setupUpdater({getWindow})`；preload 暴露 `onUpdateState`/`checkForUpdate`/`installUpdate`。通道与清单生成见 electron-builder.yml（github provider oCo0c0/aico），CI 上传清单见 release.yml |
| 2026-11-18 | 修复+新增 | **跨平台托盘恢复 + Windows 优雅退出**：① 托盘扩至 win32+darwin（Linux 桌面托盘可用性参差不创建），隐藏到托盘置 `windowHiddenToTray`，`second-instance` 与 macOS `activate` 一律 `showMainWindow()`——此前 mac/Linux 选「最小化到托盘」后窗口无恢复入口只能重启；② **Windows 退出握手**：spawn 追加第 4 路 `ipc` 通道，will-quit 发送 `adw:shutdown`（服务端走与 SIGTERM 相同的清理路径后退出），5 秒超时兜底强杀——此前 `kill()` 是 TerminateProcess，服务端信号清理不运行，bridge/pi RPC/MCP 孙进程全部孤儿化；③ 杂项：宠物窗 title `ADW Pet`→`Aico Pet`；构建配套见根 CLAUDE.md（electron-builder `mac.identity:null`、依赖分区、release 工作流） |
| 2026-09-20 | 修复+新增 | Bongo Cat 输入镜像（用户期望"自己敲键盘猫也敲"，原实现只认 agent 事件流）：① 键盘——主窗口 `webContents.before-input-event` 在主进程直接捕获（无系统级钩子、不干扰输入），按物理键盘左右分区映射左右爪（与 client `lib/paw-side.ts` 同逻辑副本），IME 组合期/纯修饰键跳过；② 鼠标——主窗口渲染层 `mousedown` 经 `notifyInputActivity` IPC 上报；③ 主进程统一转发 `adw:pet-input` 给宠物窗（宠物窗复用主 preload 才能收到），PetRoot/MascotWidget 用 `paw-tap.ts` 命令式摘/挂类重触发单次敲击动画（直改 DOM，免每键 React 重渲染）。范围说明：输入镜像仅应用聚焦时生效（系统级全局钩子需原生模块，暂不引入）；agent 活动流为全局（WS）。dev 模式链路确认：宠物窗 WS 走 vite /ws 代理 |
| 2026-09-20 | 修复 | 玻璃顶栏被原生覆盖层盖死：Windows `titleBarOverlay` 在窗口顶部画不透明实色条，此前 applyTheme 还给整条顶栏强加 `titlebar-solid` 实色（让覆盖层不像补丁的妥协），壁纸在顶栏后完全透不出。改为 **titleBarStyle hidden 无覆盖层 + 前端自绘窗口控制按钮**（client/components/WindowControls.tsx；IPC `adw:window-control` minimize/toggle-maximize/close，close 复用既有关闭行为询问；`adw:maximize-changed` 推送驱动最大化/还原图标切换，preload 暴露 `windowControl`/`onMaximizeChange`）。双击拖拽区切换最大化保留；已知取舍：Win11 原生吸附布局弹层不可用。applyTheme 移除 titlebar-solid 注入，index.css 删除对应实色规则 |
| 2026-09-20 | 更新 | 桌面宠物悬浮窗（Bongo Cat）：main.ts 新增 `createPetWindow`/`destroyPetWindow`（透明 + 无边框 + 无阴影 + screen-saver 层置顶 + skipTaskbar + focusable:false 不抢焦点，默认停靠主屏工作区右下角，页面内 -webkit-app-region 整窗拖拽，位置不持久化）；内容加载主应用 URL 附加 `?pet=1`（前端轻量分支 PetRoot，自持 /ws 连接实时反映 agent 任务动态，主窗口最小化到托盘后宠物依然工作）；新增 IPC `adw:set-pet-visible`（preload 暴露 `window.adwDesktop.setPetVisible`，由悬浮设置面板「吉祥物」开关驱动）；will-quit 时随级联清理销毁 |
| 2026-09-11 | 修复+新增 | ① 桌面包 pi 引擎 `rpc process exited (code 0)` 根因：server-bootstrap 删除 `ELECTRON_RUN_AS_NODE` 后，`process.execPath` 派生的 pi 子进程变成新 GUI 实例、被单实例锁立即退出——`pi-rpc-process.start`/`pi-provider.detectVersion` 在 `ADW_DESKTOP=1` 时显式注入该变量（回归测试覆盖）；② 新增系统托盘（win32：16px 图标、左键恢复、右键 打开/退出）+ 关闭行为询问框（最小化到托盘/直接退出，可记住选择，存 userData/settings.json，隐藏时气泡提示）；③ win 目标增加 `portable` 单文件绿色版（零安装零注册表），nsis 写 HKCU 卸载信息与 orca/VS Code 用户级安装一致（Windows 标准） |
| 2026-09-10 | 创建 | 桌面版里程碑 1：Electron 壳 + 三平台打包配置 + PATH 修复 |
