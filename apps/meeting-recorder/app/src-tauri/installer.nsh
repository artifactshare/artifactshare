!define OLD_NAME "Meeting Recorder"
!define OLD_PROGRAM "meeting-recorder-app.exe"

; An update starts this installer while the app is still closing. The installer cannot shut down an
; app that is about to end, and gives up. So this waits until the same question that the installer
; asks Windows next, whether the app runs, is answered with no.
!macro WAIT_UNTIL_CLOSED program
  StrCpy $R0 0
  ${While} $R0 < 100
    StrCpy $R2 0
    !insertmacro RestartManager_StartSession $R1
    ${If} $R1 != ""
      !insertmacro RestartManager_RegisterFile $R1 "${program}"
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
!macroend

!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode = 1
    !insertmacro WAIT_UNTIL_CLOSED "$INSTDIR\${MAINBINARYNAME}.exe"
  ${EndIf}

  ; The app had another name at first, which Windows takes for another app. This one replaces it.
  ; Its uninstaller keeps the meetings and the settings, which this app goes on using.
  ReadRegStr $R3 HKCU "${MANUKEY}\${OLD_NAME}" ""
  ${If} $R3 != ""
  ${AndIf} ${FileExists} "$R3\uninstall.exe"
    ${If} $UpdateMode = 1
      !insertmacro WAIT_UNTIL_CLOSED "$R3\${OLD_PROGRAM}"
    ${EndIf}
    !insertmacro CheckIfAppIsRunning "$R3\${OLD_PROGRAM}" "${OLD_NAME}"
    ExecWait '"$R3\uninstall.exe" /S _?=$R3' $R4
    ${If} $R4 = 0
      Delete "$R3\uninstall.exe"
      RMDir "$R3"
      DeleteRegKey HKCU "${MANUKEY}\${OLD_NAME}"
      ; An update makes no shortcuts, but those of the old app are gone.
      StrCpy $UpdateMode 0
    ${EndIf}
  ${EndIf}
!macroend
