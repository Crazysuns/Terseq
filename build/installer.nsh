; 安装目录自动补全：最终始终安装到所选目录下的 terseq 子文件夹
; electron-builder 会把这个文件作为自定义 NSIS include 编译进安装包

!include "WinMessages.nsh"

Var TerseqChanged
Var TerseqBusy

; 如果 $INSTDIR 末尾不是 terseq，则补上；是否追加写入 $TerseqChanged
Function EnsureTerseqDir
  Push $0
  Push $1

  StrCpy $TerseqChanged 0

  ; 去掉末尾多余的反斜杠
  StrLen $0 $INSTDIR
  StrCmp $0 0 done
  StrCpy $1 $INSTDIR 1 -1
  StrCmp $1 "\" 0 +2
    StrCpy $INSTDIR $INSTDIR -1

  ; 判断目录是否已经以 terseq 结尾（长度小于应用名时直接追加）
  StrLen $0 $INSTDIR
  StrLen $1 "${APP_FILENAME}"
  IntCmp $0 $1 check append check

check:
  IntOp $0 $0 - $1
  StrCpy $1 $INSTDIR "" $0
  StrCmp $1 "${APP_FILENAME}" done

append:
  StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
  StrCpy $TerseqChanged 1

done:
  Pop $1
  Pop $0
FunctionEnd

; 用户更改安装目录时触发：补全路径，并同步刷新界面输入框
Function .onVerifyInstDir
  StrCmp $TerseqBusy "1" done
  StrCpy $TerseqBusy 1

  Push $0
  Push $1

  Call EnsureTerseqDir
  StrCmp $TerseqChanged "1" 0 finish

  FindWindow $0 "#32770" "" $HWNDPARENT
  StrCmp $0 0 finish
  GetDlgItem $1 $0 1019
  StrCmp $1 0 finish
  SendMessage $1 ${WM_SETTEXT} 0 "STR:$INSTDIR"

finish:
  Pop $1
  Pop $0
  StrCpy $TerseqBusy 0

done:
FunctionEnd

; 初始化时补全一次：安装位置页打开时就显示 …\terseq
!macro customInit
  Call EnsureTerseqDir
!macroend