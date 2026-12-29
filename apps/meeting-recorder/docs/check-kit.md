# PC を調べるキット

手元の PC が、会議を録音しながらその場で文字起こしする負荷に耐えられるかを測るキットです。アプリを使うだけなら必要ありません。アプリとは別の、会議中の文字起こしを試すための音声認識を使うので、結果はアプリの速さや精度とは違います。

初回は約 1.7 GB をダウンロードします。計測は 3 分間で、その後の処理に 1〜数分かかります。計測中はサンプルの日本語音声がスピーカーから流れます。自分と相手が交互に話す会議を想定し、無音の間は文字起こしを休みます。

## Windows 10 / 11

PowerShell を開いて、次の 1 行を実行してください。

```powershell
irm https://raw.githubusercontent.com/artifactshare/artifactshare/main/apps/meeting-recorder/scripts/check.ps1 | iex
```

内蔵 GPU で試すときは、先に `$env:MEETING_RECORDER_DEVICE = 'vulkan'` を実行します。`'cpu,vulkan'` にすると、CPU と内蔵 GPU を続けて測ります。計測の長さは `$env:MEETING_RECORDER_ARGS = '--seconds 600'` のように変えられます。

## Mac（Apple シリコン、macOS 14.6 以降）

ターミナルで次の 1 行を実行してください。マイクとシステム音声の録音を許可するか聞かれたら、許可します。

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/artifactshare/artifactshare/main/apps/meeting-recorder/scripts/check.sh)
```

## 結果の見方

終わると結果のフォルダが開きます。

| ファイル | 中身 |
| --- | --- |
| `summary.txt` | ○ と × の判定 |
| `report.json` | 詳しい測定値と、30 秒ごとの負荷と遅れ。PC の型番と、使った音声機器の名前を含みます |
| `audio/`、`text/` | 録音した音声と、その文字起こし |

`audio/` と `text/` には計測中のマイクの音が入ります。結果を人に渡すときは `summary.txt` と `report.json` だけにしてください。

macOS 26 以降の Mac では、macOS に入っている音声認識も同じ音声で測り、結果を並べて出します。日本語の認識モデルがまだ Mac に入っていなければ、Apple から自動でダウンロードされます。

判定の目安は、録音が途切れないこと、文字起こしの遅れが 3 秒以内であること、会議後の処理が会議時間の半分以内で終わることです。

## 片付け

次のフォルダを削除すると、ダウンロードしたものも結果もすべて消えます。

- Windows: `%LOCALAPPDATA%\meeting-recorder-check`
- Mac: `~/Library/Application Support/meeting-recorder-check`

## キットを直したら

`gh workflow run meeting-recorder-kit.yml` で、作り直して公開します。公開したキットを Windows と Mac でダウンロードして、短く測るところまで試します。モデルを変換し直すのは `meeting-recorder-models.yml` です。変換のたびにチェックサムが変わることがあるので、公開された `SHA256SUMS` の値を `models.txt` に写してから、キットを作り直します。
