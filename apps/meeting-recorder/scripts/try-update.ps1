# Installs $Setup, an older release, presses the button that updates it and waits for $Version.
param([string]$Setup, [string]$Version)
$ErrorActionPreference = 'Stop'

Start-Process -Wait $Setup /S
$new = "$env:LOCALAPPDATA/Artifact Share Meetings/ArtifactShareMeetings.exe"
# The app had another name at first.
$old = "$env:LOCALAPPDATA/Meeting Recorder"
$app = if (Test-Path $old) { "$old/meeting-recorder-app.exe" } else { $new }
"Before: $((Get-Item $app).VersionInfo.ProductVersion)"
# The app was only in Japanese at first, and now follows the language of the PC, which is English in CI.
# For some minutes after a release, GitHub can still answer with the previous one, and the app asks
# only when it starts and once an hour.
foreach ($try in 1..5) {
    $running = Start-Process -PassThru $app -RedirectStandardError "errors-$try.txt"
    try { & "$PSScriptRoot/press.ps1" 更新する, Update -Press; break } catch {
        "Try ${try}: $_"
        Get-Content "errors-$try.txt"
        if ($try -eq 5) { throw }
        & "$PSScriptRoot/close.ps1" $running
    }
}
foreach ($i in 1..60) {
    Start-Sleep 2
    $installed = (Get-Item $new -ErrorAction SilentlyContinue).VersionInfo.ProductVersion
    if ($installed -eq $Version -and (Get-Process ArtifactShareMeetings -ErrorAction SilentlyContinue)) {
        "After: $installed"
        if (Test-Path $old) { throw 'the app with the old name is still there' }
        if (-not (Test-Path "$([Environment]::GetFolderPath('Programs'))/Artifact Share Meetings.lnk")) { throw 'the app is not in the start menu' }
        exit 0
    }
}
throw "still $installed"
