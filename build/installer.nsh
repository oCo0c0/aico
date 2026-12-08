; electron-builder NSIS 自定义脚本（buildResources/installer.nsh，安装器与卸载器编译均会 include）
;
; ── customInit / customUnInit：安装/卸载前自动结束所有 Aico 进程 ──
;
; 三类场景会产生存活的 aico.exe，让 NSIS 进程检测卡在「无法关闭应用程序」弹窗：
; 1. 托盘实例：关闭行为选「最小化到托盘」（或询问框默认项）后点 X 只是隐藏窗口，
;    主进程/服务端/孙进程全家存活——用户以为"已关闭"，安装却报占用（实机复现于 2.6.1 安装）；
; 2. 孤儿孙进程：主进程退出握手偶发超时被强杀时，服务端派生的 bridge / pi RPC / MCP
;    servers 孙进程（同为 aico.exe，ELECTRON_RUN_AS_NODE）孤儿化；
; 3. 历史残留：异常退出遗留的僵尸进程。
; 主流做法（VS Code 等）是安装器直接结束旧进程。taskkill /F /T /IM 按映像名清全部
; aico.exe（含进程树）；无匹配进程时静默失败不影响流程。此宏在 .onInit（早于进程
; 检测与文件复制）执行，与更新路径 updater.ts beforeInstall 的 taskkill 形成双保险。
!macro customInit
  nsExec::Exec 'taskkill /F /T /IM aico.exe'
  Sleep 800
!macroend

!macro customUnInit
  nsExec::Exec 'taskkill /F /T /IM aico.exe'
  Sleep 800
!macroend

; ── customRemoveFiles：替换更新模式的默认删旧目录策略 ──
;
; 默认策略（uninstaller.nsh 的 ${isUpdated} 分支）用 un.atomicRMDir 把 $INSTDIR 逐文件
; Rename 到 $PLUGINSDIR\old-install 再整体删除——"原子"换升级失败时的回滚能力。但 NSIS
; 的 Rename 不带 \\?\ 前缀，受 MAX_PATH 260 限制；本应用 node_modules（@aws-sdk/@smithy
; 等深层嵌套）安装目录内最深路径约 238 字符，加上临时目录前缀
;（<TEMP>\nsXXXXX.tmp\old-install\ ≈ 39 字符）即超 260 → Rename 必败 → 旧卸载器
; Abort 非零退出 → 安装器 uninstallOldVersion 重试 5 次 → 弹「无法关闭，请手动关闭后
; 重试」→ 升级安装必败。实测复现：D:\apply\aico 升级 2.5.8→2.5.9 稳定失败，
; 手动卸载（无 --updated 标记、走普通 RMDir /r）后重装正常——与本宏的两条路径一一对应。
;
; 改为直接递归删除：放弃回滚能力换取升级可用性；若有文件删除失败（被占用），残留
; 文件会被随后的 installApplicationFiles 覆盖，不影响升级结果。
!macro customRemoveFiles
  RMDir /r $INSTDIR
!macroend
