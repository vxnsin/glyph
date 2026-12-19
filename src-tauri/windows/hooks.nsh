; explorer menu entries for the nsis installer: "open with glyph" on files, folders and folder backgrounds.
; same keys as shell_integration() in src/shell.rs, removed again on uninstall.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\*\shell\glyph" "" "Open with glyph"
  WriteRegStr HKCU "Software\Classes\*\shell\glyph" "Icon" '"$INSTDIR\glyph.exe"'
  WriteRegStr HKCU "Software\Classes\*\shell\glyph\command" "" '"$INSTDIR\glyph.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Directory\shell\glyph" "" "Open with glyph"
  WriteRegStr HKCU "Software\Classes\Directory\shell\glyph" "Icon" '"$INSTDIR\glyph.exe"'
  WriteRegStr HKCU "Software\Classes\Directory\shell\glyph\command" "" '"$INSTDIR\glyph.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\glyph" "" "Open with glyph"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\glyph" "Icon" '"$INSTDIR\glyph.exe"'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\glyph\command" "" '"$INSTDIR\glyph.exe" "%V"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegKey HKCU "Software\Classes\*\shell\glyph"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\glyph"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\glyph"
!macroend
