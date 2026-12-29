; An update starts this installer while the app is still closing. The installer cannot shut down an
; app that is about to end, and gives up. So this waits until the same question that the installer
; asks Windows next, whether the app runs, is answered with no.
!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode = 1
    StrCpy $R0 0
    ${While} $R0 < 100
      StrCpy $R2 0
      !insertmacro RestartManager_StartSession $R1
      ${If} $R1 != ""
        !insertmacro RestartManager_RegisterFile $R1 "$INSTDIR\${MAINBINARYNAME}.exe"
        ${If} $0 = 0
          System::Call 'RSTRTMGR::RmGetList(p $R1, *i .r1, *i .r2, p 0, *i .r3) i .r0'
          StrCpy $R2 $0
        ${EndIf}
        !insertmacro RestartManager_EndSession $R1
      ${EndIf}
      ${If} $R2 <> ${ERROR_MORE_DATA}
        ${ExitWhile}
      ${EndIf}
      Sleep 100
      IntOp $R0 $R0 + 1
    ${EndWhile}
  ${EndIf}
!macroend
