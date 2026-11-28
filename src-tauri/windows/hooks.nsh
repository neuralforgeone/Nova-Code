; Uninstaller hooks (bundle.windows.nsis.installerHooks in tauri.conf.json).
;
; "Delete app data" removes %APPDATA%\<identifier>, and session worktrees live in
; its worktrees folder. Work there that was never committed and pushed would go
; with it, so the uninstaller asks first. No keeps all app data. A silent
; uninstall (/S) keeps it too.

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; The user's own Roaming folder, without changing the shell context the
    ; rest of the uninstaller depends on.
    ReadEnvStr $R0 APPDATA
    StrCpy $R3 0
    ClearErrors
    FindFirst $R1 $R2 "$R0\${BUNDLEID}\worktrees\*"
    ${DoWhile} $R2 != ""
      ${If} $R2 != "."
      ${AndIf} $R2 != ".."
        StrCpy $R3 1
        ${ExitDo}
      ${EndIf}
      FindNext $R1 $R2
    ${Loop}
    FindClose $R1
    ${If} $R3 = 1
      MessageBox MB_YESNO|MB_ICONEXCLAMATION "NovaCode's data holds session worktrees in $R0\${BUNDLEID}\worktrees. Changes in them that were not committed and pushed will be lost.$\r$\n$\r$\nDelete NovaCode's data anyway? Choose No to keep all of it." /SD IDNO IDYES +2
      StrCpy $DeleteAppDataCheckboxState 0
    ${EndIf}
  ${EndIf}
!macroend
