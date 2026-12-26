; Send King NSIS 安装 / 卸载自定义脚本
; 由 electron-builder 的 nsis include 配置加载（package.json -> build.nsis.include）

!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "MUI2.nsh"

!ifndef BUILD_UNINSTALLER
  Var AutoStartChecked
  Var AutoStartCheckbox

  ; 读取已有的开机自启动设置：全新安装默认不勾选；已存在的安装沿用用户上次的选择。
  ; 在 .onInit 中执行，因此静默更新（/S）时也能保持原来的自启动状态。
  !macro customInit
    StrCpy $AutoStartChecked "0"
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SendKing"
    ${If} $0 != ""
      StrCpy $AutoStartChecked "1"
    ${EndIf}
  !macroend

  ; 只允许安装到当前用户目录（无需管理员权限，默认 %LOCALAPPDATA%\Programs\Send King），
  ; 跳过「为所有用户 / 仅为我」选择页；安装路径仍可在目录页自由修改。
  !macro customInstallMode
    StrCpy $isForceCurrentInstall "1"
  !macroend

  ; 安装目录页之后、安装进度页之前插入「启动选项」页。
  !macro customPageAfterChangeDir
    Page custom AutoStartPageCreate AutoStartPageLeave
  !macroend

  Function AutoStartPageCreate
    !insertmacro MUI_HEADER_TEXT "启动与存储" "选择是否随 Windows 自动启动，并了解数据保存位置"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 24u "Send King 会随 Windows 登录自动启动，方便在局域网内随时接收文件。"
    Pop $0

    ${NSD_CreateCheckbox} 0 34u 100% 16u "登录 Windows 后自动启动 Send King"
    Pop $AutoStartCheckbox
    ${If} $AutoStartChecked == "1"
      ${NSD_Check} $AutoStartCheckbox
    ${EndIf}

    ${NSD_CreateLabel} 0 66u 100% 46u "后续版本会直接覆盖安装到当前安装目录，无需卸载重装。$\r$\n软件的设置、传输记录、缓存、日志与更新安装包都保存在安装目录下的 data 文件夹。"
    Pop $0

    nsDialogs::Show
  FunctionEnd

  Function AutoStartPageLeave
    ${NSD_GetState} $AutoStartCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $AutoStartChecked "1"
    ${Else}
      StrCpy $AutoStartChecked "0"
    ${EndIf}
  FunctionEnd
!endif

; 安装收尾：写入 / 移除开机自启动项，并清理 electron-builder 自动复制到
; %LOCALAPPDATA%\send-king-updater 的安装包缓存，确保软件数据只落在安装目录。
!macro customInstall
  ${If} $AutoStartChecked == "1"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SendKing" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  ${Else}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SendKing"
  ${EndIf}

  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir /r "$LOCALAPPDATA\send-king-updater"
!macroend

; 真正卸载（非更新）时移除开机自启动项。
!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SendKing"
    RMDir /r "$LOCALAPPDATA\send-king-updater"
  ${EndIf}
!macroend

; 覆盖更新时保留 $INSTDIR\data（设置、传输记录、缓存、日志、更新包），只清理程序文件；
; 普通卸载则删除整个安装目录（包括 data）。
!macro customRemoveFiles
  SetOutPath $TEMP
  ${If} ${isUpdated}
    ClearErrors
    StrCpy $1 ""
    FindFirst $0 $1 "$INSTDIR\*"
    ${DoWhile} $1 != ""
      ${If} $1 != "."
      ${AndIf} $1 != ".."
      ${AndIf} $1 != "data"
        ${If} ${FileExists} "$INSTDIR\$1\*.*"
          RMDir /r "$INSTDIR\$1"
        ${Else}
          Delete "$INSTDIR\$1"
        ${EndIf}
      ${EndIf}
      ClearErrors
      FindNext $0 $1
      ${If} ${Errors}
        ${Break}
      ${EndIf}
    ${LoopWhile} $1 != ""
    FindClose $0
    ClearErrors
  ${Else}
    RMDir /r "$INSTDIR"
  ${EndIf}
!macroend