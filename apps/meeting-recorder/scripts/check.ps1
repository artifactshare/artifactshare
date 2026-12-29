# Windows: downloads everything the check needs, runs it, and opens the results folder.
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8

    $devices = @(if ($env:MEETING_RECORDER_DEVICE) { $env:MEETING_RECORDER_DEVICE -split ',' } else { 'cpu' })
    $dir = Join-Path $env:LOCALAPPDATA 'meeting-recorder-check'
    $kit = 'https://github.com/artifactshare/artifactshare/releases/download/meeting-recorder-kit'
    $runtimeHash = @{
        cpu    = '18b422adc6866fcc0778c6505a5ea0bd5d4e10e4916cde6b8687b63ac25ae3c8'
        vulkan = '3427c6c73003fbb68faa6ff1c0a71adabf22a1814688da6bde05ed8a144a91ea'
    }
    foreach ($device in $devices) {
        if (-not $runtimeHash.ContainsKey($device)) { throw 'MEETING_RECORDER_DEVICE は cpu、vulkan、cpu,vulkan のどれかを指定してください' }
    }

    function Get-Verified($url, $path, $sha256) {
        if ((Test-Path $path) -and ((Get-FileHash $path).Hash -eq $sha256)) { return }
        Write-Host "ダウンロード中: $(Split-Path $path -Leaf)"
        curl.exe -fL --retry 3 --progress-bar -o "$path.part" $url
        if ($LASTEXITCODE -ne 0) { throw "ダウンロードに失敗しました: $url" }
        if ((Get-FileHash "$path.part").Hash -ne $sha256) { throw "ダウンロードしたファイルが壊れています: $path" }
        Move-Item -Force "$path.part" $path
    }

    New-Item -ItemType Directory -Force "$dir\models" | Out-Null
    curl.exe -fsSL --retry 3 -o "$dir\kit.zip" "$kit/meeting-recorder-windows.zip"
    if ($LASTEXITCODE -ne 0) { throw 'キットをダウンロードできませんでした' }
    Expand-Archive -Force "$dir\kit.zip" $dir

    foreach ($device in $devices) {
        $runtime = "nemo-speech-0.3.1-windows-x86_64-$device"
        Get-Verified "https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v0.3.1/$runtime.zip" "$dir\$runtime.zip" $runtimeHash[$device]
        if (-not (Test-Path "$dir\$runtime")) { Expand-Archive "$dir\$runtime.zip" $dir }
    }
    foreach ($line in Get-Content "$dir\models.txt") {
        $sha256, $url = $line -split '\s+'
        Get-Verified $url "$dir\models\$(Split-Path $url -Leaf)" $sha256
    }

    $results = "$dir\results\$(Get-Date -Format yyyyMMdd-HHmmss)"
    $extra = @($env:MEETING_RECORDER_ARGS -split ' ' | Where-Object { $_ })
    Push-Location $dir
    try {
        foreach ($device in $devices) {
            Write-Host "処理方法: $device"
            & "$dir\meeting-recorder.exe" check --device $device --runtime "$dir\nemo-speech-0.3.1-windows-x86_64-$device" --out "$results-$device" @extra
            if ($LASTEXITCODE -ne 0) { throw '計測が途中で止まりました' }
        }
    } finally { Pop-Location }
    Write-Host "結果のフォルダ: $dir\results"
    if (-not $env:CI) { Invoke-Item "$dir\results" }
}
