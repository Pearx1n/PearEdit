; PearEdit NSIS post-install hook: bind associated plain-text documents to the custom file-icon.ico
!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$INSTDIR\file-icon.ico" 0 +3
    WriteRegStr SHCTX "Software\Classes\PearEdit.Document\DefaultIcon" "" "$\"$INSTDIR\file-icon.ico$\""
    System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
