; Uninstaller hooks (bundle.windows.nsis.installerHooks in tauri.conf.json).
;
; "Delete app data" removes %APPDATA%\<identifier>, and session worktrees live in
; its wt\<repo>\ folders (older ones in worktrees\). Work there that was never
; committed and pushed would go with it, so the uninstaller asks first. No keeps
; all app data. A silent uninstall (/S) keeps it too.

; $R3 becomes 1 when DIR holds anything.
!macro NOVACODE_LOOK_IN DIR
  ClearErrors
  FindFirst $R1 $R2 "${DIR}\*"
  ${DoWhile} $R2 != ""
    ${If} $R2 != "."
    ${AndIf} $R2 != ".."
      StrCpy $R3 1
      ${ExitDo}
    ${EndIf}
    FindNext $R1 $R2
  ${Loop}
  FindClose $R1
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; The user's own Roaming folder, without changing the shell context the
    ; rest of the uninstaller depends on.
    ReadEnvStr $R0 APPDATA
    StrCpy $R3 0
    !insertmacro NOVACODE_LOOK_IN "$R0\${BUNDLEID}\worktrees"
    ClearErrors
    FindFirst $R4 $R5 "$R0\${BUNDLEID}\wt\*"
    ${DoWhile} $R5 != ""
      ${If} $R5 != "."
      ${AndIf} $R5 != ".."
        !insertmacro NOVACODE_LOOK_IN "$R0\${BUNDLEID}\wt\$R5"
      ${EndIf}
      FindNext $R4 $R5
    ${Loop}
    FindClose $R4
    ${If} $R3 = 1
      MessageBox MB_YESNO|MB_ICONEXCLAMATION "NovaCode's data holds session worktrees in $R0\${BUNDLEID}. Changes in them that were not committed and pushed will be lost.$\r$\n$\r$\nDelete NovaCode's data anyway? Choose No to keep all of it." /SD IDNO IDYES +2
      StrCpy $DeleteAppDataCheckboxState 0
    ${EndIf}
  ${EndIf}
!macroend
