!macro customHeader
  ManifestDPIAware true
  ManifestSupportedOS all
!macroend

; electron-builder's own "is the app running?" check breaks when the exe name has a space
; ("AI Limits.exe") and reports it as running forever. Replace it: just close any running copy.
!macro customCheckAppRunning
  nsExec::Exec 'taskkill /F /T /IM "AI Limits.exe"'
  Pop $0
  Sleep 800
!macroend
