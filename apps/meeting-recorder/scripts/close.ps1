# Closes the installed app as its user does. An app that was killed can block its next start for a
# moment, because Windows still knows its window.
param([Parameter(Mandatory)][Diagnostics.Process]$App)
$ErrorActionPreference = 'Stop'

$App.Refresh()
if (-not $App.CloseMainWindow()) { throw 'the app has no window to close' }
if (-not $App.WaitForExit(30000)) { throw 'the app does not close' }
