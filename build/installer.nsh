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

  ; ── 存量坏卸载器绕坑（2.6.0 及更早 → 本版的更新必败）──
  ; uninstallOldVersion 对旧卸载器【无条件传 --updated】（electron-builder 模板
  ; "always pass --updated flag"），即手动安装也绕不过；而 2.6.0 的旧卸载器在
  ; --updated 模式走 atomicRMDir 逐文件 Rename，node_modules 深路径（~238 字符）
  ; + 临时目录前缀超 MAX_PATH → Rename 必败 → 重试 5 轮 → 弹「无法关闭应用程序」。
  ; customRemoveFiles 修复只编译进【新】卸载器，管不到已装机器上的旧卸载器。
  ; 对策：预删旧安装目录的 node_modules（RMDir /r 支持超长路径），旧卸载器只剩
  ; 浅路径文件，Rename 不再超限 → 更新流程走通。全新安装无旧注册表项时为 no-op。
  ; 目录来源：InstallLocation 优先（本机实测可能为空），空则从 UninstallString
  ; （形如 "D:\dir\Uninstall aico.exe" /currentuser）剥引号后取父目录——
  ; 手写 NSIS 扫描，不依赖模板宏（用户脚本 include 早于 installUtil.nsh，
  ; GetInQuotes 等宏此处不可用）。
  ReadRegStr $R0 SHCTX "${UNINSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R0 == ""
    ReadRegStr $R1 SHCTX "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ${If} $R1 != ""
      StrCpy $R2 $R1 1
      ${If} $R2 == '"'
        StrCpy $R1 $R1 "" 1
        StrCpy $R3 0
      AdwFindQuoteLoop:
        StrCpy $R2 $R1 1 $R3
        StrCmp $R2 '"' AdwFindQuoteDone 0
        StrCmp $R2 '' AdwFindQuoteDone 0
        IntOp $R3 $R3 + 1
        Goto AdwFindQuoteLoop
      AdwFindQuoteDone:
        StrCpy $R1 $R1 $R3
        StrCpy $R3 -1
      AdwFindParentLoop:
        StrCpy $R2 $R1 1 $R3
        StrCmp $R2 '\' AdwFindParentDone 0
        StrCmp $R2 '' AdwFindParentDone 0
        IntOp $R3 $R3 - 1
        Goto AdwFindParentLoop
      AdwFindParentDone:
        StrCpy $R0 $R1 $R3
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $R0 != ""
    IfFileExists "$R0\node_modules\*.*" 0 +3
      RMDir /r "$R0\node_modules"
      Sleep 300
  ${EndIf}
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
