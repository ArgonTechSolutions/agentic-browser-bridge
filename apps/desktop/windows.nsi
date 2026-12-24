Unicode true
RequestExecutionLevel user
Name "Browser Bridge"
OutFile "BrowserBridge-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\BrowserBridge"
SetCompressor /FINAL zlib
ShowInstDetails nevershow
AutoCloseWindow true
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\ArgonBrowserBridge"
Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "windows\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Browser Bridge.lnk" "$INSTDIR\BrowserBridge.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ArgonBrowserBridge" '"$INSTDIR\BrowserBridge.exe" --startup'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ArgonBrowserBridge" "DisplayName" "Browser Bridge"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ArgonBrowserBridge" "DisplayVersion" "@VERSION@"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ArgonBrowserBridge" "Publisher" "Argon Tech Solutions"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ArgonBrowserBridge" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  IfSilent +2
  Exec '"$INSTDIR\BrowserBridge.exe"'
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ArgonBrowserBridge"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ArgonBrowserBridge"
  Delete "$SMPROGRAMS\Browser Bridge.lnk"
  !include "remove.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
