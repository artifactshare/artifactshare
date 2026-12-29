# Installs $Setup, an older release, presses the button that updates it and waits for $Version.
param([string]$Setup, [string]$Version)
$ErrorActionPreference = 'Stop'

Start-Process -Wait $Setup /S
$app = "$env:LOCALAPPDATA/Meeting Recorder/meeting-recorder-app.exe"
"Before: $((Get-Item $app).VersionInfo.ProductVersion)"
# For some minutes after a release, GitHub can still answer with the previous one, and the app asks
# only when it starts and once an hour.
foreach ($try in 1..5) {
    $running = Start-Process -PassThru $app -RedirectStandardError "errors-$try.txt"
    try { & "$PSScriptRoot/press.ps1" 更新する -Press; break } catch {
        "Try ${try}: $_"
        Get-Content "errors-$try.txt"
        if ($try -eq 5) { throw }
        Stop-Process -PassThru $running | Wait-Process
    }
}
foreach ($i in 1..60) {
    Start-Sleep 2
    $installed = (Get-Item $app -ErrorAction SilentlyContinue).VersionInfo.ProductVersion
    if ($installed -eq $Version -and (Get-Process meeting-recorder-app -ErrorAction SilentlyContinue)) {
        "After: $installed"
        exit 0
    }
}
throw "still $installed"
