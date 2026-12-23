; Included by Tauri's installer template before it defines the product name, so
; functions here have to spell it out.

!include LogicLib.nsh

!define LEGACY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\NBR Installer"
!define LEGACY_PUBLISHER "eyonasa"

; The first NBR Installer (up to 1.0.3) was made by another publisher under the
; same name and in the same folder. Remove it before anything else, so that the
; setup continues like a first installation.
Function RemoveLegacyInstaller
  Push $R0
  Push $R1
  Push $R2

  ReadRegStr $R0 HKCU "${LEGACY_KEY}" "Publisher"
  ${If} $R0 == "${LEGACY_PUBLISHER}"
    ReadRegStr $R0 HKCU "${LEGACY_KEY}" "UninstallString"
    ; The path is quoted: strip the quotes, then the file name.
    StrCpy $R1 $R0 -1 1
    ${GetParent} $R1 $R1
    ${If} $R1 != ""
    ${AndIf} ${FileExists} "$R1\uninstall.exe"
      ; `_?=` makes the uninstaller run in place, so that ExecWait really waits.
      ; Silent mode also closes the old app if it is open.
      ClearErrors
      ExecWait '$R0 /S _?=$R1' $R2
      ${IfNot} ${Errors}
      ${AndIf} $R2 = 0
        Delete "$R1\uninstall.exe"
        RMDir "$R1"
      ${EndIf}
    ${EndIf}
    ; An entry left by a failed uninstall would make the setup try it again.
    DeleteRegKey HKCU "${LEGACY_KEY}"
    DeleteRegKey HKCU "Software\${LEGACY_PUBLISHER}\NBR Installer"
    DeleteRegKey /ifempty HKCU "Software\${LEGACY_PUBLISHER}"
  ${EndIf}

  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Runs when the setup window opens, before its first page.
!define MUI_CUSTOMFUNCTION_GUIINIT AskToReplaceLegacyInstaller
Function AskToReplaceLegacyInstaller
  Push $R0
  ReadRegStr $R0 HKCU "${LEGACY_KEY}" "Publisher"
  ${If} $R0 == "${LEGACY_PUBLISHER}"
    ReadRegStr $R0 HKCU "${LEGACY_KEY}" "DisplayVersion"
    ${If} $LANGUAGE = 1036
      StrCpy $R0 "L'ancien NBR Installer $R0 est installé. Il va être fermé et remplacé par cette version."
    ${Else}
      StrCpy $R0 "The old NBR Installer $R0 is installed. It will be closed and replaced by this version."
    ${EndIf}
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "$R0" IDOK replace
    Quit
    replace:
    Call RemoveLegacyInstaller
  ${EndIf}
  Pop $R0
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; A silent setup has no window, so the check above did not run.
  Call RemoveLegacyInstaller
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; The expiry reminder starts with Windows. The app adds it back if needed.
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "NBR Installer"
  ${EndIf}
!macroend
