Unicode true
RequestExecutionLevel user
SetCompressor zlib
Name "灵感停车场"
OutFile "${OUTPUT}"
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "Idea Parking Lot"
VIAddVersionKey "CompanyName" "Idea Parking Lot"
VIAddVersionKey "FileDescription" "灵感停车场安装程序"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "Idea Parking Lot"
InstallDir "$LOCALAPPDATA\Programs\Idea Parking Lot"
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"

!define EXE "IdeaParkingLot.exe"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\IdeaParkingLot"
!define MUI_ICON "${APP_ICON}"
!define MUI_UNICON "${APP_ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "打开灵感停车场"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

!macro CheckClosed
  IfFileExists "$INSTDIR\${EXE}" 0 done
retry:
  ClearErrors
  FileOpen $0 "$INSTDIR\${EXE}" a
  IfErrors 0 closed
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "请先关闭灵感停车场，再按「重试」。" /SD IDCANCEL IDRETRY retry
  Abort
closed:
  FileClose $0
done:
!macroend
Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK "需要 64 位 Windows 10 或更新版本。"
    Abort
  ${EndIf}
  !insertmacro CheckClosed
FunctionEnd
Function un.onInit
  !insertmacro CheckClosed
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  File /r "${STAGE}/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\灵感停车场.lnk" "$INSTDIR\${EXE}"
  CreateShortcut "$DESKTOP\灵感停车场.lnk" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "灵感停车场"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
SectionEnd
Section "Uninstall"
  !include "${UNINSTALL_FILES}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\灵感停车场.lnk"
  Delete "$DESKTOP\灵感停车场.lnk"
  DeleteRegKey HKCU "${UNINSTALL}"
SectionEnd
