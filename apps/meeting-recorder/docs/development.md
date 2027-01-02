# 開発とリリースの手順

## 構成

| 場所 | 中身 |
| --- | --- |
| `src/` | `meeting-recorder` コマンド。録音、文字起こし、話者分離、会議の読み出しをする |
| `app/src-tauri/` | アプリの本体（Tauri）。録音と文字起こしは `meeting-recorder` を別のプログラムとして起動する。アプリが落ちても録音は続く |
| `app/src/` | アプリの画面（React）。ボタンなどの部品、色、文字は Artifact Share のウェブと同じ `packages/ui` を使い、会議だけの部品をここに置く |
| `macos/speech.swift` | macOS 標準の音声認識を呼ぶ補助プログラム |
| `scripts/` | 配布物の準備と確認 |
| `actions/` | インストーラーを作る手順。`meeting-recorder.yml` が使う |

AI エージェントに入れるスキルの文面は `app/src-tauri/src/skill.md` にあります。アプリが起動のたびに、入れてあるスキルを今の文面に合わせます。エージェントは CLI の同梱スキル（`packages/cli/skills/artifactshare/`）と一緒に使うので、会議のページの扱いを変えるときは両方を直します。

会議の状態は、会議ごとのフォルダのファイルだけで決まります。ファイルの意味は `src/folder.rs` の先頭にあります。

| 処理 | 使うもの | 動かす順番 |
| --- | --- | --- |
| 文字起こし | Haas-ja-v1.5（`haas-gguf`） | Windows は Vulkan、CPU の順。Mac は Metal、macOS 標準の音声認識の順 |
| 言語の判別 | Whisper tiny（`candle` で `meeting-recorder` の中で動かす） | CPU だけ。日本語の文字が少ない発言だけを調べる。動かないときは、すべて日本語として扱う |
| 英語の文字起こし | Parakeet TDT 0.6B v3（NeMo-Speech.cpp） | 話者分離と同じ。英語の発言があるときだけデータを取得し、`transcript.json` で `unread` の付いた発言を埋める |
| 話者分離 | Nemotron 3 Diarization（NeMo-Speech.cpp） | Windows は Vulkan、CPU の順。Mac は Metal、CPU の順。どれも動かなければ、分けずに文字起こしだけ残す |
| 議事録 | 利用者の PC にある Claude Code、Codex、Antigravity、Grok Build、OpenCode のどれか | 設定で選んだもの。会議ごとに変えられる |

録音が始まると、アプリは文字起こしのプログラムを止めます。終わった分は会議のフォルダの `transcribing/` に残り、次はその続きから始めます。文字起こしは、途中だった会議を先に、残りは録音した順に進めます。

モデルの取得元とチェックサムは `app/src-tauri/src/model.rs` にあります。

## 手元で動かす

コマンドは、書いてなければ `apps/meeting-recorder/` で実行します。

Rust の安定版が必要です。Linux では `libasound2-dev` も入れてください。Linux で動くのは音声認識の計測（`check --no-record`）だけで、相手の音声の録音には対応していません。

```bash
cargo test
cargo run --release -- record --out results/audio   # 別の端末で stop results/audio を実行すると止まる
cargo run --release -- transcribe results/audio --engine cpu=<haas-gguf のフォルダ> --speakers cpu=<NeMo-Speech.cpp のフォルダ> --models <モデルのフォルダ>
```

アプリの画面は `app/` にあります。Node.js と pnpm が必要です。録音と文字起こしは、同じフォルダに置いた `meeting-recorder` を起動して行います。

```bash
pnpm install --frozen-lockfile
cd app
cargo build --workspace   # app/src-tauri と meeting-recorder を target/debug に作る
pnpm tauri dev
```

Mac で macOS 標準の音声認識を使うとき（`--engine macos`）や測るときは、補助プログラムを同じフォルダに作ります。Xcode 26 以降が必要です。

```bash
xcrun swiftc -O -parse-as-library -swift-version 5 -target arm64-apple-macos14.6 macos/speech.swift -o target/release/macos-speech
```

`haas-gguf` は `scripts/haas.sh` が、NeMo-Speech.cpp は `scripts/speakers.sh` が用意します。どちらも GitHub Actions の Windows と Mac で動かす前提です。

## ブラウザから開く

`artifact-share://record` というリンクで、アプリの「会議を録音する」の画面が開きます。どのウェブページからも開けるので、リンクだけで録音は始めません。

## 確認

変更を出す前に、次を通します。

```bash
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
(cd app && pnpm build)
```

画面を変えたときは、リポジトリのルートで `pnpm lint`、`pnpm typecheck`、`pnpm check:doctor` も通します。

会議アプリか `packages/ui` を変える PR では、`.github/workflows/meeting-recorder.yml` が Windows、Mac、Linux で同じ確認をし、Windows と Mac のインストーラーも作ります。Windows ではインストールして、サンプルの文字起こしまで試します。Mac のテストは Intel 機で動くので、Apple シリコン用のアプリは作れても起動はできません。Mac 向けのコードの clippy は Linux で動かします。依存ライブラリのビルド結果は main で保存し、PR ではそれを読むだけです。

## リリース

main にマージして `meeting-recorder.yml` が通ると、`release-meeting-recorder.yml` がそのインストーラーを [preview リリース](https://github.com/artifactshare/artifactshare/releases/tag/meeting-recorder-preview)に出します。版は `0.2.<meeting-recorder.yml の実行番号>` です。README、`PRODUCT.md`、`docs/` だけの変更では動きません。

- **Windows:** 自動で公開します。1 つ前の版からの更新も、その場で試します。
- **Mac:** `release-meeting-recorder.yml` が Developer ID で署名し、Apple の公証を通したものを `signed-macOS` に置きます。続けて GitHub の Apple シリコンの Mac で `try-app.sh` を動かし、署名、macOS の配布元チェック、CPU での文字起こしと話者分離、起動を確かめます。文字起こしのコードが、公開中の Mac 版を作ったときと同じなら、そのまま公開します。

GitHub の Mac は仮想マシンで、GPU のドライバーが落ちるため、GPU での文字起こしは試せません。文字起こしのコードを変えた版は、公開せずに警告を出して終わります。その版は Apple シリコンの実機で確かめてから、同じ実行の id を渡して公開します。どのファイルを比べるかは、`release-meeting-recorder.yml` の `Compare the speech code with the last release` にあります。文字起こしのファイルを足したら、ここにも足してください。

```bash
gh run list --workflow release-meeting-recorder.yml --event workflow_run   # 署名した実行の id を調べる
gh run download <署名した実行の id> --name signed-macOS --dir release
git checkout <インストーラーを作った meeting-recorder.yml の実行のコミット>
scripts/try-app.sh release/ArtifactShareMeetings.dmg   # 最後に The app works. と出れば成功
gh workflow run release-meeting-recorder.yml -f run=<署名した実行の id>
```

録音は、どちらの確認でも試しません。録音のコードや、署名、権限を変えたときは、実機で短い録音をして、自分の声と PC の音の両方が文字になることを確かめてください。

Mac の確認が一時的な理由で失敗したときは、その実行の失敗したジョブだけをやり直せば、続きから公開まで進みます。

`try-app.sh` のサンプルは 1 分ほどです。文字起こしか話者分離を変えたときは、10 分ほどの音声でも、抜けた文がないか確かめてください。0.1.12 の「発言が消える」不具合は、短いサンプルでは見つかりませんでした。

入っているアプリは、起動したときと 1 時間ごとに新しい版を探し、`TAURI_SIGNING_PRIVATE_KEY` で署名した更新だけを受け取ります。この鍵は GitHub の `production` Environment にあります。なくすと更新を届けられなくなり、入れ直してもらうことになるので、控えを取っておきます。

Mac の署名と公証は `scripts/sign-macos.sh` がします。使う秘密の値は、GitHub の `production` Environment にある次の 5 つです。どれかが空だと、Mac の署名は失敗します。Windows の公開は続きます。

| 名前 | 中身 |
| --- | --- |
| `APPLE_CERTIFICATE` | Developer ID Application の証明書と秘密鍵をまとめた `.p12` を base64 にしたもの |
| `APPLE_CERTIFICATE_PASSWORD` | `.p12` のパスワード |
| `APPLE_API_KEY` | 公証に使う App Store Connect API キーの id |
| `APPLE_API_ISSUER` | API キーの Issuer ID |
| `APPLE_API_KEY_P8` | API キーの `.p8` ファイルの中身 |

証明書の期限は 2028-01-30 です。それまでに作り直し、`APPLE_CERTIFICATE` と `APPLE_CERTIFICATE_PASSWORD` を入れ替えます。

手元の Mac で署名だけを試すときは、`APPLE_CERTIFICATE` と `APPLE_CERTIFICATE_PASSWORD` だけを環境変数に入れ、`installer-macOS` をダウンロードしたフォルダを渡して `scripts/sign-macos.sh release` を実行します。公証していないので、公開には使いません。
