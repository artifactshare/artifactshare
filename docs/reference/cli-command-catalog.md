# CLI コマンド設計表

ステータス: 現行仕様 v0.9 (2026-07-13)

関連文書:

- `packages/cli/README.md` — CLI の利用者向けセットアップとコマンド例
- `packages/cli/skills/artifactshare/SKILL.md` — エージェントが使う CLI ワークフロー

## 現状

CLI は投稿、更新、設定編集、削除、対象解決、成果物一覧、読み戻し、ローカル保存、共有 URL の初回入口、コメント読み書き、プロファイル管理、ローカル認証情報の削除、プロジェクト作成、既存成果物の移動、Skill の導入・更新まで対応している。コマンドを追加するたびに対象指定、主要フラグ、成功・失敗 JSON、終了コード、命名、ページング、非対話時の挙動を個別に決めると、利用者とエージェントの双方にとって覚えにくい CLI になってしまう。

この文書は、CLI コマンドの利用者向け説明と、成功時の `data`・失敗時の `error.code` をまとめたリファレンスである。コマンドごとの機能対応、公開面の担当、MCP とエージェントの対応関係は `packages/contract/src/capability-matrix.json` で一元管理する。新しい CLI コマンドの要否、命名、主要フラグは、この文書と共有契約を同じ変更で更新してから実装する。


## 文書の扱い

能力表 `apps/web/app/lib/cli-capability-matrix.json` は `packages/contract/src/capability-matrix.json` から自動生成されるファイルで、CLI・MCP・エージェントの機能と各公開面の対応・参照関係を機械検査するための基準になる。この文書の一覧と `cli-reference-surface.generated.json` は、CLI コマンドの説明とビルド済みヘルプのスナップショットを保持する参照文書であり、能力表の生成元ではない。実体を変更したら共有契約を更新し、`pnpm check:contract-surfaces` を実行する。

- CLI コマンドの一覧、追加の判断、未実装管理はこの文書を基準にする。
- 実装済みコマンドの細かい制約は、実装コードと自動テストで固定する。
- 古い CLI 実装仕様と調査記録は整理済みであり、新しいコマンド設計の基準には使わない。
- コマンドの最新仕様は実装とこの文書を優先する。

## 全体方針

- 出力形式は、成功・失敗とも最上位に `schema_version`（整数、現行値 2）、`ok`、`command` を置き、成功時は `data`、失敗時は `error` を返す。
- 成功時の JSON は標準出力へ、失敗時の JSON は標準エラー出力へ出し、失敗時の標準出力は空にする。
- 終了コードは成功 `0`、失敗 `1`、利用者中断 `130` の 3 種類に絞る。失敗の種別は終了コードではなく `error.code` で表す。
- 対話可能な端末では人間向けの出力を既定とし、非対話・パイプ・`CI=true` の環境では JSON 出力を既定とする。`--json` を明示したときは常に JSON で出力する。
- 主要コマンドは Artifact Share の仕事単位に合わせて名付ける。MCP ツール名や内部 API 名をそのままコマンド名にしない。
- 認可、容量、共有範囲、プロジェクト検証のルールはサービス層に集約し、CLI は薄い変換にとどめる。
- 未認証のまま `share` / `update` / `download` を実行した場合、対話可能な端末では device login へ進み、完了後に元の操作を再実行する。非対話環境では `auth_required` を返して終了する。
- 保存済みプロファイル由来の `kind: "session"` トークンが認証付きコマンドで API 401 を返した場合、保存済みの更新用資格情報でセッショントークンを更新し、元の操作を 1 回だけ再試行する。更新できない場合のみ `auth_required` を返す。`share` / `update` / `download` / `artifacts get` の JSON 出力では、既存の pending device 認証導線へ進む。
- `ARTIFACTSHARE_TOKEN`・`--token`・`profiles import-token` 由来の `kind: "api_token"` プロファイルで API 401 が返った場合は `token_invalid` のままとし、device 認証や自動更新へ切り替えない。
- `ARTIFACTSHARE_TOKEN` または `--token` の値が `asb_` で始まる場合は、取り込み前の bot トークンとして扱い、送信せずに `bot_token_not_imported` を返す。復旧は `profiles import-token` での 1 回だけの取り込みと、その後の `--profile <name>` の指定である。サーバーも Bearer で受けた `asb_` トークンを DB を引かずに 401 `bot-token-not-imported` で拒否し、応答にトークンを含めない。
- 旧 raw token 形式の保存済みプロファイルは認証済みとして扱わず、改めて `login` または `profiles import-token` で作り直す。
- 出力形式の唯一の例外は `preview`（`preview start`）である。常駐プロセスとして ready JSON を 1 行だけ標準出力へ出したあと、セッション終了までローカルサーバーとして動き続ける。1 実行につき 1 つの出力オブジェクトを返す原則を外れるのはこのコマンドだけで、`preview next` / `preview done` / `preview reply` / `preview stop` を含むほかの全コマンドは従来どおり単一の JSON で終了する。

## 共通フラグ

各コマンドは次の共通フラグを受け取る。例外として、`profiles import-token` はトークンを標準入力からのみ受け取るため `--token` を `unknown_option` で拒否する。また `skills *` はローカルファイル操作だけを行うため、認証フラグを渡されても API 呼び出しには使わない。

| flag                            | 既定                                                        | 役割                                                                                                            |
| ------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `--json`                        | 非対話時は自動で有効                                        | 安定した JSON 形式で出力する                                                                                    |
| `--base-url <url>`              | `ARTIFACTSHARE_BASE_URL` または `https://artifactshare.com` | 接続先を切り替える                                                                                              |
| `--token <token>`               | `ARTIFACTSHARE_TOKEN`                                       | Bearer トークンを渡す                                                                                           |
| `--profile <name>`              | 既定プロファイルまたは作業ディレクトリ設定                  | 保存済みの CLI 認証情報を選ぶ                                                                                   |
| `--allow-plaintext-token-store` | 無効                                                        | OS の credential store が使えない POSIX 環境で、パーミッション 0600 の平文トークン保存を許す（Windows では利用不可） |
| `--insecure-localhost`          | 無効                                                        | localhost の HTTPS 開発サーバーの自己署名証明書のみ許可する                                                     |

API への通信は `HTTPS_PROXY` / `HTTP_PROXY`（小文字も可）で指定したプロキシを通り、`NO_PROXY` に挙げたホストへは直接つなぐ。どちらも設定されていなければ直接つなぐ。

## 共有契約とスナップショットの同期

コマンドの存在、使い方、オプション名の基準は `packages/cli/src/index.ts` の定義とビルド済み CLI の実ヘルプである。`packages/contract/generate-surfaces.mjs` はトップレベルとサブコマンドの `--help` を実行し、`apps/web/app/lib/cli-reference-surface.generated.json`、能力表、OpenAPI、同梱 Skill のコマンド一覧を 1 つの共有契約からまとめて生成する。

CLI のコマンドやオプションを変更したら、CLI をビルドして `pnpm generate:contract-surfaces` を実行し、README と同梱 Skill のコマンド例がスナップショットと一致することを確認する。`pnpm check:cli-reference` は最新のビルド済みヘルプ、コミット済み JSON、文書中のコマンド例の整合性を検査する。この内部リファレンスは成功・失敗 JSON の詳細を、README と同梱 Skill は利用者向けの手順をそれぞれ担い、説明文をスナップショットへ重複させない。

## command 一覧

| command                                                                                                       | 状態   | 役割                                                                                                                                                                                                                                                                                                                                                                                                                                        | 対象指定                                                                                    | 固有の主要 flag                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `share <path>`                                                                                                | 実装済 | 単一ファイル（HTML / Markdown / PDF / MP4 動画。`.pdf` は大文字・小文字を問わず先頭が `%PDF-` のものだけを PDF、`.mp4` は大文字・小文字を問わず 4 バイト目から `ftyp` box を持つものだけを動画とし、上限は成果物ごとに 25 MiB）またはフォルダを新規共有する。プロジェクト投稿はそのプロジェクトの届け先へ、宛先なしは home へ投稿する                                                                                                                                                                                                                                                                                                                          | path（positional）                                                                          | `--project`（名前で共有先を解決）/ `--project-id` / `--home` / `--visibility`（投稿単位の上書き）/ `--grant-email`（複数）/ `--key`（安定キーで作成または版更新）/ `--skill`（この版を書くのに使ったスキル。`update` と `append` でも使える）/ `--without-skill`（スキルを使わずに書いた版として記録する）                                                                                                                                            |
| `update <target> <path>`                                                                                      | 実装済 | 既存成果物へ新しい版を追加する                                                                                                                                                                                                                                                                                                                                                                                                              | 成果物 ID / 共有 URL / sandbox URL                                                          | （共通のみ。投稿系 flag は拒否）                                                                                                                                                                                                                                                                             |
| `append <target> <path>`                                                                                      | 実装済 | Markdown は現在の source の末尾、HTML は大文字・小文字を区別しない `</body>` の直前へ、区切りを加えずに UTF-8 ファイルを追記する。HTML に `</body>` がなければ末尾へ追記し、同じ共有 URL で新版を作成する。PDF、動画、静的サイトには追記できない                                                                                                                                                                                                                                   | 成果物 ID / 共有 URL / sandbox URL                                                          | （共通のみ）                                                                                                                                                                                                                                                                                                 |
| `edit <target>`                                                                                               | 実装済 | 既存成果物の表示タイトル、共有範囲、個別共有、保存先を変更する                                                                                                                                                                                                                                                                                                                                                                              | 成果物 ID / 共有 URL / sandbox URL                                                          | `--title` / `--visibility private\|workspace\|project\|link` / `--grant-email`（複数）/ `--revoke-email`（複数）/ `--project-id` / `--home`                                                                                                                                                                                 |
| `delete <target>`                                                                                             | 実装済 | 自分が投稿した成果物を版履歴ごと完全に削除する                                                                                                                                                                                                                                                                                                                                                                                              | 成果物 ID / 共有 URL / sandbox URL                                                          | （共通のみ）                                                                                                                                                                                                                                                                                                 |
| `resolve <value>`                                                                                             | 実装済 | 対象候補を探す                                                                                                                                                                                                                                                                                                                                                                                                                              | URL / ID / タイトル / プロジェクト名                                                        | （共通のみ）                                                                                                                                                                                                                                                                                                 |
| `artifacts list`                                                                                              | 実装済 | 成果物一覧を取得し、後続操作の ID を探す。`--project-id` 指定時はプロジェクト閲覧権限スコープで他メンバー所有分も返し (`owner_email` つき)、指定なしと `--home` は自分の投稿分のみ                                                                                                                                                                                                                                                          | なし                                                                                        | `--project-id` / `--home` / `--query` / `--cursor`                                                                                                                                                                                                                                                           |
| `artifacts get <target>`                                                                                      | 実装済 | 単一ファイルの本文、または静的サイトのメタデータと保持版数・論理バイト数を読み戻す。PDF と動画は本文を読み戻せないため download を使う                                                                                                                                                                                                                                                                                                                                                                                              | 成果物 ID / 共有 URL / sandbox URL                                                          | `--version <version-id>` / `--offset` / `--include`（`versions` / `comments`）                                                                                                                                                                                                                                                          |
| `artifacts versions <target>` | 実装済 | HTML、Markdown、静的サイトの保存済みバージョンを50件ずつ取得する | 成果物 ID / 共有 URL / sandbox URL | `--cursor`（共通 flag も使用可） |
| `download <target>` / `download --project-id <id>`                                                            | 実装済 | 単体 mode は単一ファイル（PDF と動画は元の `.pdf` / `.mp4` のバイト列のまま）または静的サイト一式をローカルへ保存する。別のワークスペースのスキルはスクリプトを除いて保存する。project mode はプロジェクトの全可視資料を `<output>/<artifactId>/` へ一括保存し、`<output>/index.json` に ok / unchanged / skipped / failed を記録する。再実行は差分同期で、version が一致する資料は unchanged としてファイル取得しない (`spa` / `workspace_app` は skipped、失敗 >= 1 で exit 1)。`<target>` と `--project-id` は排他で、project mode は `--output` 必須 | 成果物 ID / 共有 URL / sandbox URL、または `--project-id`                                   | `--output` / `--force`（project mode では artifact 単位の置換）                                                                                                                                                                                                                                              |
| `open <target>`                                                                                               | 実装済 | エージェントが共有 URL を受け取ったときの初回入口。作業ディレクトリの Claude Code / Codex / Cursor を検出して user scope Skill を導入または更新し、読み戻す                                                                                                                                                                                                                                                                                 | 成果物 ID / 共有 URL / sandbox URL                                                          | （共通のみ。内部的に `ai-tools ensure --tool auto`（user scope）相当を先に行う。検出がなければ user scope の Codex、Claude Code、Cursor を対象にする。Cursor project scope は自動導入しない。既存の project scope Skill は、管理対象の旧 Cursor rule の移行を除き、自動更新・削除しない）                                                               |
| `whoami`                                                                                                      | 実装済 | サインインした利用者とワークスペースを表示する                                                                                                                                                                                                                                                                                                                                                                                              | なし                                                                                        | （共通のみ）                                                                                                                                                                                                                                                                                                 |
| `doctor`                                                                                                      | 実装済 | 認証、投稿先、通信、投稿可否、管理対象 Skill の更新状態を確認する                                                                                                                                                                                                                                                                                                                                                                           | なし                                                                                        | （共通のみ）                                                                                                                                                                                                                                                                                                 |
| `projects list`                                                                                               | 実装済 | 投稿先プロジェクトを探す                                                                                                                                                                                                                                                                                                                                                                                                                    | なし                                                                                        | （共通のみ。全件返しでページングなし）                                                                                                                                                                                                                                                                       |
| `projects create <name>`                                                                                      | 実装済 | プロジェクトを作成し、直後の `share --project-id` に渡せる ID を返す                                                                                                                                                                                                                                                                                                                                                                        | name（positional）                                                                          | `--description` / `--visibility workspace\|private`（省略時は `default_project_visibility`）                                                                                                                                                                                                                |
| `projects edit <id>`                                                                                          | 実装済 | プロジェクトの名前、説明、共有範囲、メンバー、アーカイブ状態を変更する                                                                                                                                                                                                                                                                                                                                                                        | id（positional）                                                                            | `--name` / `--description` / `--visibility workspace\|private` / `--add-email`（複数）/ `--remove-email`（複数）/ `--archive` / `--unarchive`                                                                                                                                                                |
| `comments list <target>`                                                                                      | 実装済 | コメントを読む                                                                                                                                                                                                                                                                                                                                                                                                                              | 成果物 ID / 共有 URL / sandbox URL                                                          | （共通のみ。上限 50 スレッド + `has_more`）                                                                                                                                                                                                                                                                  |
| `comments post <target>`                                                                                      | 実装済 | 成果物全体または本文範囲へコメントする                                                                                                                                                                                                                                                                                                                                                                                                      | 成果物 ID / 共有 URL / sandbox URL                                                          | `--body` / `--reply-to` / `--quote` / `--quote-before` / `--quote-after` / `--agent`                                                                                                                                                                                                                         |
| `comments edit <target>`                                                                                      | 実装済 | 自分が投稿したコメント本文を編集する                                                                                                                                                                                                                                                                                                                                                                                                        | 成果物 ID / 共有 URL / sandbox URL                                                          | `--message-id` / `--body`                                                                                                                                                                                                                                                                                    |
| `comments resolve <target>`                                                                                   | 実装済 | コメントスレッドを対応済みにする                                                                                                                                                                                                                                                                                                                                                                                                            | 成果物 ID / 共有 URL / sandbox URL                                                          | `--thread-id`                                                                                                                                                                                                                                                                                                |
| `comments reopen <target>`                                                                                    | 実装済 | 対応済みコメントスレッドを再オープンする                                                                                                                                                                                                                                                                                                                                                                                                    | 成果物 ID / 共有 URL / sandbox URL                                                          | `--thread-id`                                                                                                                                                                                                                                                                                                |
| `comments delete <target>`                                                                                    | 実装済 | コメント単体またはスレッド全体を完全に削除する                                                                                                                                                                                                                                                                                                                                                                                              | 成果物 ID / 共有 URL / sandbox URL                                                          | `--thread-id` / `--message-id`（省略時はスレッド全体）                                                                                                                                                                                                                                                       |
| `move <target>`                                                                                               | 実装済 | 成果物をプロジェクトへ移動、またはホームへ戻す                                                                                                                                                                                                                                                                                                                                                                                              | 成果物 ID / 共有 URL                                                                        | `--project-id` / `--home`（排他）/ `--keep-visibility`（`--project-id` と併用）。新しい主導線は `edit <target> --project-id <id>` または `edit <target> --home`                                                                                                                                                   |
| `preview <file>`（内部 subcommand は `preview start`）                                                        | 実装済 | ローカルの `.md` / `.html` 1 ファイル（PDF と動画は対象外）を製品 viewer 同等の描画で `127.0.0.1` に配信し、ブラウザで要素・本文選択への注釈下書きと明示バッチ送信を受ける。未認証で動くローカル機能で、preview 自体は何もアップロードしない（共有は画面の共有ダイアログからのみ）。ready JSON（`url` / `session` / `share_origin` / `reused` / sanitized `agent`）を 1 行出した後はセッション終了まで動き続け、ファイル保存で自動リロードする                                                                                                      | file（positional。`.md` / `.html`）                                                         | `--no-open`（ブラウザを開かない）                                                                                                                                                                                                                                                                            |
| `preview next`                                                                                                | 実装済 | 未処理の注釈バッチを全件返す（non-claiming。再実行でも未完了分は再び返る）。`--wait` で送信まで long-poll し、一つのsessionでは一つのactive waitだけが次の配達を予約する。`timed_out` / `session_ended` は正常な空結果。生きたセッションがなければ `preview_session_not_found`                                                                                                                                                    | file（positional、任意）または `--session`（省略時は唯一の live セッション）                | `--wait <sec>`（0-3600）/ `--session <id>`                                                                                                                                                                                                                                                                   |
| `preview done`                                                                                                | 実装済 | 標準入力の `{"items": [...]}`（各 item は `thread` / `generation` / `outcome: fixed\|skipped` / 任意 `note`）で対応結果を報告する。generation 単位で冪等                                                                                                                                                                                                                                                                                   | file（positional、任意）または `--session`                                                  | `--stdin`（必須）/ `--session <id>`                                                                                                                                                                                                                                                                          |
| `preview reply`                                                                                               | 実装済 | 注釈スレッドへ返信を追記する。スレッド状態は変えない                                                                                                                                                                                                                                                                                                                                                                                        | file（positional、任意）または `--session`                                                  | `--thread <id>` / `--body <text>` / `--session <id>`                                                                                                                                                                                                                                                         |
| `preview history` | 実装済 | 送信したバッチごとに、指摘（コメント・anchor・送信時のメッセージ）、送信時と各完了報告時のファイル内容、AI の完了報告（`fixed` / `skipped`。人の承認ではない）をローカルの履歴として読む。preview 終了後も読め、外部へは送らない。2 MiB を超える内容は revision と大きさだけ残す | file（positional）または `--session` | `--batch <id>`（1 バッチの全内容）/ `--session <id>` |
| `preview stop`                                                                                                | 実装済 | 生きた preview セッションを終了する。注釈はディスクに保存されたまま残る                                                                                                                                                                                                                                                                                                                                                                     | file（positional、任意）または `--session`                                                  | `--session <id>`、`--force`                                                                                                                                                                                                                                                                                             |
| `login`                                                                                                       | 実装済 | 本人の手元マシンで立ち会うエージェントには `--preset agent` を使い、投稿・更新を承認した1プロジェクトへ制限する。`--project <正確な名前またはID>` を付けるとブラウザは固定先の確認だけになり、省略時は従来の選択UIを使う。CIはtoken注入、共用エージェント基盤はモデルsandbox外のworkspace管理botを使う。`login` / `whoami` は短命sessionと自動更新用credentialの期限を分けて返す                                                            | なし                                                                                        | `--profile` / `--preset agent\|unrestricted` / `--project` / `--allow-plaintext-token-store`                                                                                                                                                                                                                 |
| `logout`                                                                                                      | 実装済 | 選択したプロファイルの保存済みローカル認証情報を削除する。プロファイルのメタ情報は残す                                                                                                                                                                                                                                                                                                                                                      | なし                                                                                        | `--profile`                                                                                                                                                                                                                                                                                                  |
| `init`                                                                                                        | 実装済 | フラグなしは作業ディレクトリの Claude Code / Codex / Cursor を検出して user scope の同梱 Skill を導入または更新し、次の手順（サインイン・共有）を案内する。`--profile` / `--project-id` 指定時は `.artifactshare/config.local.json` へ既定プロジェクト・プロファイルを保存する                                                                                                                                                              | なし                                                                                        | `--profile` / `--project-id` / `--dry-run`（フラグなし時のみ有効）。フラグなしは内部的に `ai-tools ensure --tool auto`（user scope）相当を行う。検出がなければ user scope の Codex、Claude Code、Cursor を対象にする。Cursor project scope は自動導入しない。既存の project scope Skill は、管理対象の旧 Cursor rule の移行を除き、自動更新・削除しない |
| `profiles list` / `profiles use <name>` / `profiles import-token --profile <name>` / `profiles delete <name>` | 実装済 | ローカルプロファイルを一覧・切り替えし、標準入力の API トークンを保存済みプロファイルへ取り込み、不要なプロファイル項目と認証情報を削除する                                                                                                                                                                                                                                                                                                 | プロファイル名                                                                              | `import-token` は標準入力のみ。`--token` や位置引数でトークンを受けない。`asb_` prefix の bot トークンは rotation 付き refresh で取り込み、既存 credential の上書きは `--force` が必要（`--force` は API トークン取り込みでは no-op）。失効済み bot トークンは `bot_token_invalid`                           |
| `config get [key]` / `config set <key> <value>` / `config unset <key>`                                        | 実装済 | home 投稿の届け先と新規プロジェクトの既定共有範囲を利用者またはリポジトリ単位で確認・保存・削除する。正本は `home_audience`（`private` = 自分だけ、`workspace` = 社内全員）、`default_artifact_visibility` は互換 alias、`default_project_visibility` は `projects create` 用                                                                                                                                                               | `home_audience` / `default_artifact_visibility`（互換 alias）/ `default_project_visibility` | `--scope user\|repository\|effective`（`get`。省略時 `effective`）/ `--scope user\|repository`（`set` / `unset` で必須）。値は `workspace\|private`。keyless `config get --json` は `home_audience` だけを返し、他の key は明示する                                                                          |
| `skill init <name>` | 実装済 | スキルのひな形のフォルダ `<name>/` を作る。`SKILL.md`（frontmatter の `name` / `description`、手順・決まりごと・書き換える箇所の節）と `references/example.md` を書き、次に `skill publish <folder>` を案内する。通信もサインインもしない。中身のあるフォルダは上書きせず `output_exists` で拒む | スキルの名前（英小文字・数字・単独のハイフン、64 文字まで） | `--dir`（作る場所。省略時は今のフォルダ）/ `--json` |
| `skill publish <folder>` / `skill publish github:<owner>/<repo>/<path>[@<ref>]` | 実装済 | `SKILL.md` の frontmatter（`name` / `description`）を持つフォルダをスキルとして公開する。同じ名前で再度公開すると同じ URL に新しい版を足し、`folder_sha256` を返す。中身が今の版と同じなら版を足さない（`result.changed: false`）。GitHub のフォルダ（`github:` の形か `https://github.com/<owner>/<repo>/tree/<ref>/<path>`）を指すと、手元のファイルを読まずにその時点のコミットを公開し（だれでも見られないリポジトリは、ワークスペースと連携した GitHub App のインストールのうちリポジトリの持ち主のものを通して読む）、以後サーバーが約 1 時間ごとに確認して新しいコミットを新しい版にする（追従）。追従するかの既定はワークスペースの設定で決まり、`--follow` / `--pin` で上書きする。固定（`--pin`）したスキルは版を変えず、新しいコミットを `skill get` の `following.newer_commit` で示し、エージェントが会話の中で更新するか確かめる。同じ GitHub のフォルダから公開し直すと更新する。スクリプトが変わるコミットも同じく新しい版にする。追従で入った版のスクリプトが前の版より明らかに多く失敗すると、前の版に戻す。スキルは 500 ファイル・合計 25 MB まで。手元のフォルダから公開すると追従をやめる（`result.stopped_following: true`）。スクリプトの実行場所は宣言しない。シェルを使えない AI はまずサーバーで実行し、ネットワーク・パッケージ・コマンド・ファイルが足りなければ、サーバーが足りないものを示して手元での実行に切り替える。`skills` フラグを有効にしたワークスペースだけで使える。既存のスキルに版を足せる（`--to`、GitHub への追従、MCP の `update_skill`）のは、スキルの持ち主、管理する人（`skill_maintainers`）、ワークスペース管理者だけで、共有範囲やプロジェクトのロールでは足せない。それ以外の人は `skill_write_forbidden` で拒み、メッセージと `details.owner_name` に持ち主の名前を出す。同じ名前で公開すると、自分が持ち主のスキルに版を足すか、自分のスキルを新しく作る。bot のトークンでは、bot が投稿可を持つプロジェクトへの公開（`--project`）と、そこにある bot が持ち主か管理する人のスキルへの版の追加（`--to`）だけができ、GitHub のフォルダからの公開はできない | `--to` 指定時はそのスキル（ID または URL） | `--project`（ID または正確な名前）/ `--to` / `--follow` / `--pin` |
| `skill get [<skill>]` | 実装済 | 書く前に従うスキルの `SKILL.md` とファイル一覧（各ファイルの `sha256`、スクリプトなら `executable: true`）を読み、どう選んだか（既定か、指定か）とあわせて読んだ記録を残す。スキルを指定しないと `--project`、なければ作業ディレクトリの既定プロジェクトの既定スキル、それもなければ自分の既定スキル、それもなければワークスペースの既定スキルを読む。`--name` は名前かタイトル（大文字・小文字と全角・半角を区別しない）で探し、`--artifact` は更新するファイルの最新版が沿ったスキルを先に当てる。`--none` は人が「スキルなし」と指示したことを記録し、何も読まない。従うスキルがなければ `data.skill` は `null` | スキル（ID または URL）。省略時は既定スキル | `--project`（ID または正確な名前）/ `--name` / `--artifact`（ID または URL）/ `--none` / `--skill-version`（スキル指定時のみ） |
| `skill file <path>` | 実装済 | スキルのファイルを 1 つ読む。別のワークスペースのスキルのスクリプトは `skill_not_approved` で拒む | ファイルのパス（`skill get` の `files[].path`） | `--skill` / `--project` / `--name` / `--artifact` / `--skill-version` |
| `skill path [<skill>]` | 実装済 | スキルの版を設定フォルダ配下の `skill-cache/<skill-id>/<version-id>` に取り出し、各ファイルの `sha256` とフォルダハッシュを確かめてからパスを返す。スクリプトには実行権限を付ける。中身が一致すれば再利用し、変わっていれば取り直す | スキル（ID または URL）。省略時は既定スキル | `--project` / `--skill-version` |
| `skill default show` | 実装済 | プロジェクトに投稿するとき（`--project`）、またはプロジェクトの外に投稿するときに、エージェントが探す既定スキルをプロジェクト、本人、ワークスペースの順に表示し、どれが使われるかを示す。閲覧者が開けるスキルだけを数える | なし | `--project`（ID または正確な名前） |
| `skill default set <skill>` / `skill default clear` | 実装済 | プロジェクトの既定スキル（プロジェクトの管理者かワークスペース管理者）、自分の既定スキル、ワークスペースの既定スキル（`--workspace`。ワークスペース管理者だけ。社内全員に共有したスキルに限る）を設定・解除する。エージェントはプロジェクト、本人、ワークスペースの順に既定を探す。スキルは同じワークスペースのもので、設定する人が開けるものに限る | `set` はスキル（ID または URL） | `--project`（ID または正確な名前。省略時は自分の既定）/ `--workspace` |
| `skill maintainers list <skill>` / `skill maintainers add <skill> <email or user ID>` / `skill maintainers remove <skill> <email or user ID>` | 実装済 | スキルを変えられる人（持ち主、管理する人、ワークスペース管理者）を表示し、管理する人を追加・削除する。追加・削除できるのはスキルの持ち主とワークスペース管理者だけで、管理する人自身はできない。追加できるのは、スキルのワークスペースの有効なメンバーか bot で、スキルを開ける人に限る。すでに管理する人なら追加しても、管理する人でなければ外しても、何も変えずに成功する（`changed: false`）。変えたときだけ設定の操作履歴に `skill.maintainer.add` / `skill.maintainer.remove` を残す。bot のトークンでは使えない | スキル（ID または URL）。`add` / `remove` は相手のメールアドレスかユーザー ID | `--json` |
| `skill transfer <skill> --to <email or user ID>` | 実装済 | スキルの持ち主を、同じワークスペースの有効なメンバーか止まっていない bot で、スキルを開ける人に渡す。渡せるのはスキルの持ち主とワークスペース管理者だけ。前の持ち主は管理する人に残し（`--no-keep` で残さない）、新しい持ち主が管理する人だったらその行を外す。スキルの既定、版、使える人は変えない。GitHub のフォルダから更新しているスキルは、新しい持ち主の名前で更新を続ける。前の持ち主が `skill publish` で使っていた同じ名前のキーも新しい持ち主に移るので、新しい持ち主が同じ名前で公開するとこのスキルの版になる。持ち主だけのスキルは新しい持ち主の自分だけの場所に移り、bot には渡せない。今の持ち主に渡すと何も変えずに成功する（`changed: false`）。渡したときだけ設定の操作履歴に `skill.owner.transfer` を残す。bot のトークンでは使えない | スキル（ID または URL） | `--to`（相手のメールアドレスかユーザー ID）、`--no-keep`、`--json` |
| `skill restore <skill> --skill-version <n>` | 実装済 | スキルの前の版を、新しい版として戻す。その版のファイル行を写して同じ URL に新しい版を足すので、版の番号は進み、どの版も消さない。ファイルは送り直さず、保存済みのファイルをそのまま使う。スキルを使うすべての AI が、次の `skill get` から戻した中身を読む。今の版がすでに同じファイルなら何も変えずに成功する（`changed: false`）。GitHub のフォルダから自動で更新しているスキルは戻した版に固定し（`stopped_following: true`）、次のコミットで上書きしない。再開は、スキルのページの「自動で取り込む」か、`skill publish github:<repository>/<path> --to <skill> --follow`。戻せるのはスキルの持ち主、管理する人、ワークスペース管理者だけ。戻したときだけ、設定の操作履歴に `skill.version.publish`（`skill_source: restore`、`restored_from` に戻した版の番号）を残す。エージェントのトークンでは使えない | スキル（ID または URL） | `--skill-version`（戻す版の番号）、`--json` |
| `skill copy <skill>` | 実装済 | 開けるスキルを複製して、自分が持ち主の新しいスキルにする。名前は SKILL.md の名前のまま。元のスキルの今の版のファイル行を写して最初の版にするので、ファイルは送り直さず、`folder_sha256` は元の版と同じになる。置き場所は自分の場所（開けるのは自分だけ）で、`--project` を付けると投稿できるプロジェクトに置く。どのスキルのどの版から複製したかを `skill_copies` に記録し、複製のページに「〇〇 の vN から複製」と出す（元のスキルを開ける人にはリンク、開けない人や元が消えたあとは文字だけ）。複製は GitHub から更新せず、元のスキルにあとから足された版も届かない。同じスキルをもう一度複製すると、前に作った複製を返す（`created: false`）。同じ場所に同じ名前の別のスキルがあるときは複製しない。設定の操作履歴に `skill.version.publish`（`skill_source: copy`、`copied_from` に元のスキルの ID）を残す。エージェントのトークンでは使えない | スキル（ID または URL） | `--project`（複製を置くプロジェクトの ID か名前）、`--json` |
| `skill list` | 実装済 | 開けるワークスペースのスキルを一覧する。各スキルの使える人（`audience`）、既定になっている場所（`defaults`。ワークスペース、自分、見られるプロジェクト）、開けるファイルのうちそのスキルで作られたものの数（`made_count`）、スクリプトの有無を返し、投稿先のプロジェクトに既定がないときに AI が使うスキル（`default_chain`）で終わる。スキルを読んだ記録は残さない。`skills` フラグを有効にしたワークスペースだけで使える | — | — |
| `skill show <skill>` | 実装済 | スキルを 1 つ説明する。AI への指示の例（`asks`）、使える人、既定になっている場所、そのスキルで作られた開けるファイルの最新数件（`made`）を返す。スキルを読んだ記録は残さない | スキル（ID または URL） | — |
| `ai-tools ensure`                                                                                               | 実装済 | 同梱 Skill を未導入なら導入し、古ければ更新する                                                                                                                                                                                                                                                                                                                                                                                             | なし                                                                                        | `--tool auto\|codex\|claude\|cursor` / `--scope` / `--dry-run`。`auto` は user scope のみ（`--scope` 省略または `--scope user`。`--scope project` は `validation_failed`）。Cursor user scope は `SKILL.md`、Cursor project scope は `ai-tools install --tool cursor --scope project` による `.cursor/skills/artifactshare/` への明示導入                                                        |
| `ai-tools install` / `update` / `remove`                                                                        | 実装済 | 同梱 Skill を明示的な対象へ導入・更新・削除する                                                                                                                                                                                                                                                                                                                                                                                             | なし                                                                                        | `--tool` / `--scope` / `--dry-run`、`install` / `update` は `--force` も                                                                                                                                                                                                                                     |
| `ai-tools list`                                                                                                 | 実装済 | 同梱 Skill の導入状況を確認する                                                                                                                                                                                                                                                                                                                                                                                                             | なし                                                                                        | （共通のみ。全 tool × scope を返す）                                                                                                                                                                                                                                                                         |

`ai-tools` は旧名 `skills` から改名した（CLI 0.29.0）。`skills <サブコマンド>` は help に出さない別名として残り、`ai-tools <サブコマンド>` と同じ処理を行い、JSON の `command` も `ai-tools <サブコマンド>` を返す。導入済みの同梱 Skill や既存のスクリプトが書く `skills ensure` などはそのまま動く。ワークスペースのスキルを読む・公開する・既定を決めるのは `skill`。

`skill` の結果の `url` はスキルのページ（`https://<app>/skills/<id>`）で、`<skill>` にはこの URL も ID も渡せる。スキルはファイルとして開かないので、`/a/<id>` はスキルのページへ転送し、リンクで共有することもできない。

生成 snapshot の public command path は次のとおりである。command の追加・削除時は実 help から JSON を再生成し、この一覧と README の一覧を同時に更新する。

`ai-tools`、`ai-tools ensure`、`ai-tools install`、`ai-tools list`、`ai-tools remove`、`ai-tools update`、`append`、`artifacts`、`artifacts delete`、`artifacts get`、`artifacts list`、`changelog`、`comments`、`comments delete`、`comments edit`、`comments list`、`comments post`、`comments reopen`、`comments resolve`、`config`、`config get`、`config set`、`config unset`、`delete`、`doctor`、`download`、`edit`、`init`、`login`、`logout`、`move`、`open`、`preview`、`preview done`、`preview next`、`preview reply`、`preview start`、`preview stop`、`profiles`、`profiles delete`、`profiles import-token`、`profiles list`、`profiles use`、`projects`、`projects create`、`projects edit`、`projects list`、`resolve`、`share`、`skill`、`skill copy`、`skill default`、`skill file`、`skill get`、`skill init`、`skill list`、`skill maintainers`、`skill path`、`skill publish`、`skill restore`、`skill show`、`skill transfer`、`update`、`whoami`

`artifacts delete <artifact-id-or-url>` はトップレベルの `delete` の別名で、引数、オプション、出力は同じです。どちらも JSON の `command: "delete"` と schema version `2` を返します。

`api <operation>` / `mcp <tool>` の低レベル逃げ道、主要 command の `--data` 入力、`doctor --strict`、GitHub Actions OpenID Connect の短命 token exchange は、この表の通常 command には含めない。実利用で主要 command では覆えない操作が出た段階で、個別 spec を作ってから追加する。

## 追加優先度

### 今回実装済み

- `open <target>` / `share <path>`: AI に頼む主要な行動に合わせ、共有 URL を読む入口を `open`、ローカルファイルやフォルダを共有する入口を `share` にする。旧 `agent open` と `publish` は後方互換 command として残さない。`schema_version` は 2、CLI package は `0.2.0` に上げる。
- `edit <target> --retain-versions N`: 所有者が最新 N 件の対象版を残す。`N` は 1 以上の整数で、`all` を指定すると残す版数の制限を解除する。定期更新用クライアントが作成した、または割り当てられたファイルでは、以前のクライアントによる版も含め、publisher の資格情報で追加した公開版だけを数える。それ以外の版はすべて残し、このルールは unrestricted の所有者認証でも変わらない。それ以外のファイルでは、これまでどおりすべての公開版を数える。現在の版は常に残す。設定時と更新時に対象となる古い公開版を削除してストレージ使用量を減らす。CLI では unrestricted の所有者認証を使う。publisher は API 経由で作成・割り当て済みの成果物の保持数だけを変更でき、agent プリセットは利用できない。成功応答の `retain_versions` は設定値（制限なしは `null`）、`deleted_versions` は今回削除した版数を返す。残る版の番号とコメントは保持する。所有者は共有ページの履歴でも残す版数を設定でき、既存の版を削除する場合は確認が必要になる。閲覧権限がある人が設定により削除された版を開くと、削除理由と最新版へのリンクを表示する（HTTP 410）。制限を解除しても削除済みの内容は復元されない。
- `edit <target>`: 投稿後に表示タイトル、共有範囲、個別共有、保存先を 1 回で整えられるようにする。`--visibility private|workspace|project|link` を指定できる。`project` には編集後の保存先がプロジェクトであることが必要で、同じコマンドに `--project-id <id>` を指定してもよい。home での明示的な `--visibility project`（`--home` との併用を含む）は変更せずに拒否する。project の共有範囲を持つ成果物を home に移す場合、`project` を明示指定していなければ `private` になる。`--visibility project` を指定した編集では、移動、タイトル、共有設定をまとめて保存する。これらを逐次適用する場合は、移動、タイトル、共有設定の順に適用し、先に成功した変更は後続失敗時もロールバックしない。既存の `move` は移動だけの後方互換 command として残し、新しい案内では `edit --project-id` / `edit --home` を主導線にする。
- `projects create <name>`: ローカルで作った静的サイトやレポートを、新しいプロジェクトを作ってから同じ CLI 流れで `share --project-id` できるようにする。MCP の `create_project` と Web のプロジェクト作成に対応する CLI 面である。`--visibility` 省略時はリポジトリ設定、利用者設定、`workspace` の順で解決し、不正値は `validation_failed` にする。
- `move <target> --project-id <id> [--keep-visibility] | --home`: `--home` へ仮置きした成果物を後からプロジェクトへ整理し、誤ったプロジェクトから戻せるようにする。移動は個別共有先を追加しないが、`project` 共有範囲の成果物では参照するプロジェクトのメンバーが変わるため、成功 `data` で移動後の保存先と共有範囲の扱いを返す。所有者またはワークスペース管理者が `private` の成果物を、メンバーだけが閲覧できて社外のメンバーがいないプロジェクトへ移すと、同じ書き込みで共有範囲を `project` にする（既存の個別共有先は残る）。`--keep-visibility` を付けると `private` のまま移す。移動先が「社内全員」のプロジェクトや社外のメンバーがいるプロジェクトのときは `private` のまま移し、`data.share.audience` に理由とプロジェクトへ共有する方法（`edit <id> --visibility project`）を返す。`edit --project-id` も同じ規則に従い、同じ呼び出しで `--visibility` を指定したときはその指定を優先する。`project` 共有範囲の成果物をホームへ戻す場合は、ホームにメンバーが存在しないため `private` へ落とす。`share --key` の安定キーは移動に追従せず、移動前の保存先で同じ key を再投稿した場合は既存の `key_target_moved` になる。
- `delete <target>`: MCP の `delete_artifact` と同じく、自分が投稿した成果物だけを版履歴ごと削除する。管理者による代理削除は CLI には持たせない。成功 `data` は削除対象の `id` と `deleted: true` を返す。
- `artifacts list`: `update`、`move`、`delete`、`artifacts get`、`comments list` の対象 ID が手元にない場面で、自分が投稿した成果物を新しい順に返す。最初から全文検索や複雑なフィルタを入れず、`--project-id` / `--home` / `--query` で絞る。成功 `data` は次ページ取得用に `has_more` と `next_cursor` を持ち、`--cursor` で続きを取得する。
- `comments edit` / `comments resolve` / `comments reopen` / `comments delete`: MCP の `update_comment` / `resolve_comment` / `reopen_comment` / `delete_comment` と同じコメントサービス層を使い、`comments list` が返す `thread_id` と `message_id` を後続操作へ渡せるようにする。編集は投稿者本人だけ、解決と再オープンはスレッド作成者・成果物所有者・ワークスペース管理者だけ、削除は投稿者本人・成果物所有者・ワークスペース管理者だけができる。`comments delete` は取り消せない操作で、`--message-id` を省略するとスレッド全体を削除する。
- Antigravity は Codex と同じ `.agents/skills` を読む。`--tool antigravity` は Codex の配置先を選び、結果の `tool` は `codex` になる。別のエージェントを検出し、ホームに Antigravity の設定（`~/.gemini/config`、`~/.gemini/antigravity`、`~/.gemini/antigravity-cli`）があるときは、自動設定が `~/.agents/skills` にも導入する。
- `init`（フラグなし）のオンボーディング: 初見の利用者がコピペで打つ初手を `init` にそろえる。フラグなし `init` は作業ディレクトリの Claude Code / Codex / Cursor を検出し、user scope の同梱 Skill を導入または更新してから、サインインと共有の次手順を案内する。検出がなければ user scope の Codex、Claude Code、Cursor を対象にする。Cursor project scope は自動導入せず、`ai-tools install --tool cursor --scope project` が明示 opt-in である。既存の project scope Skill は、管理対象の旧 Cursor rule の移行を除き、自動更新・削除しない。user scope の古い管理対象 Skill は自己更新する。`--profile` / `--project-id` 指定時の既定保存は据え置く。

### 今はつくらない

- `doctor --strict`: CI で終了コードによる厳格判定が必要になるまで追加しない。現状は `doctor --json` の `data` を呼び出し側が読む。
- 主要 command の `--data`: 現在の追加候補は通常の引数で表せる。JSON 入力は全 command の入力契約を増やすため、複雑な一括操作が出るまで保留する。
- `api <operation>` / `mcp <tool>`: 主導線を弱くするため、主要 command で覆えない具体的な操作が出るまで追加しない。
- GitHub Actions OpenID Connect token exchange: 現状の CI 正式経路は `ARTIFACTSHARE_TOKEN`。監査や Team 運用の必要が固まってから扱う。

## 既存 command の成功 `data`

実装済 command が成功時に返す `data` の要点。最上位の `schema_version` / `ok` / `command` は契約どおり共通。
`skills *`、`init`、`open`、`doctor` を除く通常 command は、主操作の成功後に古い管理下 user scope Skill を更新した場合、任意で `skills.auto_update.targets` を返す。
各 target は `tool` / `scope` / `path` / `action` / `installed_version` / `bundled_version` と、更新できず明示更新が必要な場合の `update_command` を持つ。
未導入の Cursor user-scope Skill は通常 command では作成しない。
これは additive な field 追加なので `schema_version` は 2 のまま維持する。

| command                                           | `data` の主なフィールド                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `share`                                           | `artifact`（`id` / `url` / `kind`）、`version`（`id`）、`result.created`（`--key` の版更新では `false`）、`destination`（`type` と `project_id`）、`share`（`visibility` / `grant_emails`）、`key`（`--key` 指定時のみ）、`warnings`（任意。`code` / `message`）、`skill_check`（任意。skills が有効なワークスペースで、宛先の既定スキルか直前に読んだスキルがあるときだけ。`status` / `used` / `expected` / `message`）                                                                                                                                                                                                                                                                            |
| `skill publish` | `artifact`（`id` / `url` / `kind: "skill"` / `name`）、`version`（`id` / `number` / `folder_sha256`）、`result`（`created`（同じ名前の再公開と `--to` では `false`）/ `changed`（中身が同じで版を足さなかったら `false`）/ `stopped_following`）、`source`（GitHub から公開したときだけ。`repository` / `path` / `ref` / `commit` / `url`。それ以外は `null`）、`share.visibility` |
| `skill get` | `source`（`requested` / `artifact` / `project` / `user` / `workspace` / `null`）、`project_id`、`skill_id`、`skill`（`id` / `name` / `description` / `url` / `version`（`id` / `number` / `folder_sha256` / `source_url`）/ `skill_md` / `scripts_approved`（別のワークスペースのスキルなら `false`）/ `files`（`path` / `sha256` / `size` / `executable`（スクリプトなら `true`））/ `following`（GitHub のフォルダを追従しているとき。`rolled_back_commit`（スクリプトの失敗が前の版より大きく増えたため戻したコミット）。`follows`（新しいコミットを取り込むか）、`newer_commit`（固定中で、新しいコミットがあるとき）。CLI 0.26.1 のために `waiting_commit: null` と `waiting_scripts: []` も返す））。従うスキルがなければ `skill` は `null` で、`candidates`（開けるワークスペースのスキル。`id` / `name` / `title` / `description`、20 件まで）と `more_candidates` を返す。`--name` に当たるスキルがないか複数あるときは `name_match`（`none` / `many`）も返す |
| `skill file` | `source`、`project_id`、`skill_id`、`path`、`sha256`、`size`、`encoding`（`utf-8` / `base64`）、`content` |
| `skill path` | `source`、`project_id`、`skill_id`、`skill`（`id` / `name` / `url`）、`version`、`path`、`cache`（`hit` / `filled` / `repaired`）、`scripts`（`path`） |
| `skill default` | `project_id`（自分かワークスペースの既定なら `null`）、`workspace`（`--workspace` のとき `true`）、`skill`（`id` / `name`。解除したら `null`） |
| `skill default show` | `destination`（`id` / `name`。プロジェクトの外なら `null`）、`project` / `user` / `workspace`（それぞれ設定されていて開けるスキルの `id` / `name` / `title`。なければ `null`）、`effective`（`project` / `user` / `workspace` / `null`） |
| `skill maintainers` | `skill`（`id` / `name`）、`owner` と `maintainers[]`（`id` / `name` / `email` / `kind`: `human` / `bot`。`maintainers[]` には `added_at` も）、`can_manage`（自分が追加・削除できるか）。`add` / `remove` では `action`、`changed`（何も変えなかったら `false`）、`person`（追加・削除した相手。外す相手が管理する人でなければ `null`）も返す |
| `skill transfer` | `skill maintainers` と同じ `skill`、`owner`（新しい持ち主）、`maintainers[]`、`can_manage`（渡したあとも自分が持ち主を変えられるか）に加えて、`changed`（今の持ち主に渡して何も変えなかったら `false`）、`previous_owner`、`kept_previous`（前の持ち主を管理する人に残したか） |
| `skill restore` | `id`、`name`、`url`、`version_id` / `version_number`（戻したあとの今の版）、`folder_sha256`（戻した版と同じ）、`restored_from`（戻した版の番号）、`changed`（今の版がすでに同じファイルで何も変えなかったら `false`）、`source`（GitHub から更新しているスキルなら `repository` / `path` / `ref` / `commit` / `url` / `follows`。それ以外は `null`）、`stopped_following`（自動の取り込みを止めて固定したら `true`） |
| `skill copy` | `id`、`name`、`url`（複製の URL）、`visibility`（`private`。`--project` なら `project`）、`version_id` / `version_number`（複製の今の版）、`folder_sha256`（複製した版と同じ）、`created`（前に作った複製を返したら `false`）、`copied_from`（`id` / `name` / `version_number`。複製した元のスキルと版） |
| `skill init` | `name`、`path`（作ったフォルダの絶対パス）、`files`（書いたファイルのフォルダ内パス）、`next_command`（フォルダを公開するコマンド） |
| `skill list` | `skills`（`id` / `name` / `title` / `description` / `url` / `version` / `updated_at` / `audience`（`kind`: `workspace` / `project`（`project` は見られないプロジェクトなら `null`）/ `people` / `only_owner`（`mine`）/ `link`）/ `defaults`（`kind`: `workspace` / `user` / `project`（`project`））/ `made_count` / `has_scripts` / `mine`）、`default_chain`（`project`（ここでは常に `null`）/ `user` / `workspace`（各 `id` / `name` / `title` か `null`）/ `effective`（`user` / `workspace` / `null`）） |
| `skill show` | `skill`（`skill list` の 1 件と同じ形）、`default_chain`、`asks`（`prompt` / `when`）、`made`（`id` / `title` / `url` / `made_at` / `made_by` / `skill_version`） |
| `update`                                          | `artifact`（`id` / `url` / `kind`）、`version`（`id`）、`result.updated`、`skill_check`（任意。skills が有効なワークスペースで、宛先の既定スキルか直前に読んだスキルがあるときだけ。`status` / `used` / `expected` / `message`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `append`                                          | `artifact`（`id` / `url` / `kind`）、`version`（`id`）、`result.appended`、`skill_check`（任意。skills が有効なワークスペースで、宛先の既定スキルか直前に読んだスキルがあるときだけ。`status` / `used` / `expected` / `message`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `edit`                                            | `artifact`（`id` / `url`）、`title`、`destination`（`type` と `project_id`）、`share`（`visibility`）                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `delete`                                          | `id`、`deleted`（常に `true`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `resolve`                                         | `query`、`candidates`、`has_more`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `artifacts list`                                  | `artifacts`（`id` / `title` / `share_url` / `visibility` / `updated_at` / `project_id` / `artifact_kind` / `retain_versions` / `version_count` / `total_size_bytes`、project 指定時は `owner_email` も）、`limit`、`has_more`、`next_cursor`（`--cursor` で継続。破損や filter 変更後の再利用は `validation_failed`）                                                                                                                                                                                                                                                                                  |
| `artifacts get` | `id`、`share_url`、`version_id`、`retain_versions`、`version_count`、`total_size_bytes`。単一ファイルは `format`、`content`、`size_bytes`、`truncated`、`next_offset`、任意で `versions` / `comments`。静的サイトは `artifact_kind: static_site` とメタデータのみ（`--include`、`--version`、`--offset` は不可） |
| `artifacts versions` | `id`、`retain_versions`、`version_count`、`total_size_bytes`、`versions`（`version_id`、`created_at`、`size_bytes`、`is_current` ほか）、`limit`、`has_more`、`next_cursor` |
| `open`                                            | `skills`（`dry_run` / `targets`。暗黙準備では user scope を `installed` または `updated`、既存の project scope は対象に含めない）、`open`（単一ファイルは `kind: "read"` と `artifact`、静的サイトや複数ファイルは `kind: "download_required"` と `next_command`）                                                                                                                                                                                                                                                                          |
| `comments list`                                   | `artifact_id`、`share_url`、`comments`（スレッドの配列。各スレッドは `id` / `status` / `anchor` / `messages`。各メッセージは `message_id` / `author_name` / `author_email` / `agent` / `body` / `created_at` / `updated_at`）、`has_more`                                                                                                                                                                                                                                                                                                   |
| `comments post`                                   | `artifact_id`、`share_url`、`thread_id`、`reply`、`thread`（`comments list` と同じスレッド形式）                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `comments edit`                                   | `artifact_id`、`share_url`、`thread_id`、`thread`（編集後のスレッド）                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `comments resolve` / `comments reopen`            | `artifact_id`、`share_url`、`thread_id`、`thread`（状態変更後のスレッド）                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `comments delete`                                 | `artifact_id`、`share_url`、`thread_id`、`deleted`（常に `true`）、`thread_deleted`、任意で `thread`（コメント単体削除でスレッドが残る場合）                                                                                                                                                                                                                                                                                                                                                                                                |
| `download`                                        | `artifact`（`id` / `url` / `kind`）、`version`（`id`）、`destination.path`、`files`（`count` / `total_size_bytes`）、`backup_paths`（置換後に保持した元データと旧 index の復旧先。置換がなければ空配列。失敗 envelope では復旧先をエラーで案内）                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `whoami`                                          | API の `user` / `workspace` / `auth` 相当の情報に加え、CLI 側で確定した `credential_source`。device-login profile は `session_expires_at`、`refresh_credential_expires_at`、`renewal`（`kind` / `trigger`、bot profile は `recovery` も）を返し、古い保存済み credential の未知の期限は null。API token / 直接 bearer は `renewal.kind: "none"`                                                                                                                             |
| `doctor`                                          | `next_command`（次に実行すべきコマンド。問題がなければ null）、`base_url`、`config`（`local` / `project` / `global` / `effective`）、`skills`（`bundled_version` / `update_available` / `update_command` / `targets`）、`auth`（`credential_source` / `profile` / `token_present` など）、`destination`、`network`、`upload`                                                                                                                                                                                                                |
| `login`                                           | `profile`、`status`、`token_store`、`user`、`workspace`、`expires_at`（互換 field）、`session_expires_at`、`refresh_credential_expires_at`、`renewal`（`kind: "automatic"` / `trigger: "session_unauthorized_once"`）                                                                                                                                                                                                                                                        |
| `logout`                                          | `profile`、`credential_removed`、`token_store`（認証情報がなければ null）                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `profiles list`                                   | `default_profile`、`profiles`（`name` / `base_url` / `token_present` / `is_default` など）                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `profiles import-token`                           | `profile`、`token_store`、`user`、`workspace`、`base_url`、bot トークン取り込み時のみ `kind: "bot"`                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `profiles delete`                                 | `profile`、`credential_removed`、`token_store`（認証情報がなければ null）、`profile_deleted`、`previous_default`、`default_profile`                                                                                                                                                                                                                                                                                                                                                                                                         |
| `config get`                                      | 対象 key ごとの `value` と `source`（`repository` / `user` / `product_default`。個別スコープの未設定は `value: null`）。keyless `config get --json` は `home_audience` のみ。`default_project_visibility` と互換 alias は key を明示した場合だけ返す                                                                                                                                                                                                                                                                                        |
| `config set` / `config unset`                     | `scope`、`path`、対象 key の解決後 `value` と `source`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `projects list`                                   | `default_project_id`、`projects`（`id` / `name` / `description` / `base_visibility` / `file_count` / `updated_at` / `is_default`）                                                                                                                                                                                                                                                                                                                                                                                                          |
| `projects create`                                 | `project`（`id` / `name` / `description` / `base_visibility`）、`next_command`（`share --project-id <id>` の例）                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `projects edit`                                   | `project`（`id` / `name` / `description` / `base_visibility` / `file_count` / `archived`）、`audience`（メールアドレス配列）                                                                                                                                                                                                                                                                                                                                                                                                                |
| `move`                                            | `artifact`（`id` / `url`）、`destination`（`type` と `project_id`）、`share`（`visibility` / `project_audience_may_change` / `audience`）                                                                                                                                                                                                                                                                                                                                                                                                   |
| `preview`（`preview start`）                      | ready JSON 1 行のみ: `url`、`session`、`share_port` 由来の `share_origin`、`reused`、通知先を含まない `agent`（`provider` / `transport` / `capability` / `state` / 任意の `failure_code`）、隔離時のみ `quarantined`。envelope 終了後もプロセスは配信を継続する（全体方針の例外を参照）                                                                                                                                                                                                 |
| `preview next`                                    | `items`（各 item は `thread` / `generation` / `batch_id` / `status` / `anchor` / `comment` / `messages`）、`revision`（現在の内容 hash）、通知先を含まない `agent`、任意で `timed_out` / `session_ended`。同じ session の active long-poll は一つだけで、競合する `next` は batch を取得しない                                                                                                                                                                                         |
| `preview done`                                    | `results`（item ごとの `accepted` / `stale` / `already_reported` / `unknown_thread`）、`revision`、通知先を含まない `agent`                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `profiles use`                                    | `default_profile`、`previous_default`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `init`                                            | `mode`（`onboarding` / `config`）で分岐。`onboarding` は `skills`（`dry_run` / `targets`。暗黙準備では user scope を `installed` または `updated`、既存の project scope は対象に含めない）、`signed_in`、`next_steps`（各 `id` / `title` / `command` と任意の `done`。`login` step には `requires_browser_approval` / `awaits_user_action`）。`config` は `path`（`.artifactshare/config.local.json`）、`written`、`config`（`default_profile` / `default_project_id`）、任意で `read_path` / `git_exclude_applied` / `git_exclude_warning` |
| `ai-tools ensure` / `install` / `update` / `remove` | `dry_run`、`targets`（`tool` / `scope` / `path` / `action`、任意で `update_command`）。`ensure --tool auto` は user scope のみ。暗黙準備を行う `init` / `open` の `skills.targets` は、user scope の導入または更新だけを返す                                                                                                                                                                                                                                                                                                                |
| `ai-tools list`                                     | `bundled_version`、`targets`（`tool` / `scope` / `path` / `detected` / `installed` / `managed` / `installed_version` / `update_available`）                                                                                                                                                                                                                                                                                                                                                                                                 |

実装済の `data` はこの表の部分集合であり、契約の追加方針に沿ってフィールドを増やす。

## 失敗 `error.code`

`error.code` は `snake_case` の安定識別子で、エージェントと CI はこれで分岐する。
認証、対象未検出、容量、検証、通信などの共通 code は各 command でも同じ語彙を使う。
command 固有の代表 code を補足する。

| command                                           | 固有・代表の `error.code`                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `share`                                           | `destination_conflict`、`project_not_found` / `project_ambiguous`（`--project` 指定時）、`self_upload_disabled`、`file_too_large`、`file_count_exceeded`、`storage_limit_exceeded`、`key_target_moved` / `key_kind_mismatch` / `key_conflict` / `key_visibility_mismatch`（`--key` 指定時） |
| `skill publish` | `artifact`（`id` / `url` / `kind: "skill"` / `name`）、`version`（`id` / `number` / `folder_sha256`）、`result`（`created`（同じ名前の再公開と `--to` では `false`）/ `changed`（中身が同じで版を足さなかったら `false`）/ `stopped_following`）、`source`（GitHub から公開したときだけ。`repository` / `path` / `ref` / `commit` / `url`。それ以外は `null`）、`share.visibility` |
| `skill get` / `skill file` / `skill path` | `feature_disabled`（スキル ID を指定したとき。既定スキルを読むときは、スキルが無効なワークスペースでも失敗せず、スキルなしを返す）、`target_not_found`（スキルかプロジェクトを開けない）、`project_not_found` / `project_ambiguous`（`--project` を名前で指定）、`no_default_skill`（`file` / `path` で既定スキルがない）、`skill_file_not_found`、`skill_not_approved`（別のワークスペースのスキルのスクリプト。`path` はキャッシュがあっても拒む）、`skill_hash_mismatch`（保存された中身が公開時のハッシュと違う）、`skill_cache_failed`（`path` の書き込み失敗） |
| `skill default` | `feature_disabled`、`forbidden`（プロジェクトの管理者でもワークスペース管理者でもない）、`skill_not_shared_with_workspace`（`--workspace` に社内全員に共有していないスキルを指定した）、`skill_not_in_workspace`、`skill_not_shared_with_project`（プロジェクトの既定に、プロジェクトに置かれておらずワークスペースにも共有されていないスキルを指定した）、`project_archived`、`target_not_found` |
| `skill maintainers` | `feature_disabled`、`target_not_found`（開けないスキル）、`forbidden`（持ち主でもワークスペース管理者でもない。メッセージで持ち主の名前を示す。bot のトークンも同じ code で拒む）、`skill_maintainer_not_found`（スキルのワークスペースに、そのメールアドレスかユーザー ID の有効なメンバーも bot もいない）、`skill_maintainer_cannot_open`（相手がスキルを開けない。`details.person`） |
| `skill transfer` | `feature_disabled`、`target_not_found`（開けないスキル）、`forbidden`（持ち主でもワークスペース管理者でもない。メッセージで持ち主の名前を示す。bot のトークンも同じ code で拒む）、`skill_recipient_not_found`（スキルのワークスペースに、そのメールアドレスかユーザー ID の有効なメンバーも止まっていない bot もいない）、`skill_recipient_cannot_open`（相手がスキルを開けない。`details.person`）、`skill_recipient_needs_project`（持ち主だけのスキルを bot に渡そうとした。`details.person`）、`validation_failed`（`--to` がない） |
| `skill restore` | `feature_disabled`、`target_not_found`（開けないスキル）、`skill_write_forbidden`（持ち主でも管理する人でもワークスペース管理者でもない。`details.owner_name` に持ち主の名前）、`skill_version_not_found`（その番号の版がない。残すバージョン数の設定で消えた版も含む）、`scope-denied`（エージェントのトークン）、`self_upload_disabled`、`validation_failed`（`--skill-version` がないか番号でない） |
| `skill copy` | `feature_disabled`、`target_not_found`（開けないスキル）、`skill_not_in_workspace`（ほかのワークスペースのスキル）、`skill_name_taken`（同じ場所に同じ名前の別のスキルがある。`details.skill` にそのスキルの `id` / `name`）、`scope-denied`（エージェントのトークン）、`self_upload_disabled`、`project_not_found` / `project_ambiguous`（`--project`） |
| `skill init` | `validation_failed`（名前がない、またはスキルの名前の規則に合わない）、`output_exists`（フォルダがあって空ではない） |
| `skill list` / `skill show` | `feature_disabled`、`target_not_found`（`show` で開けないスキル） |
| `update`                                          | `expected_version_required`、`target_not_found`、`artifact_kind_mismatch`、`self_upload_disabled`、`file_too_large`、`validation_failed`                                                                                                                                                     |
| `edit`                                            | `target_not_found`、`destination_conflict`、`invalid_destination`、`workspace_unavailable`、`too_many_grants`、`validation_failed`、`service_error`                                                                                                           |
| `projects edit`                                   | `target_not_found`、`forbidden`、`project_archived`、`project_name_conflict`、`too_many_grants`、`validation_failed`、`auth_required`、`token_invalid`、`network_failed`、`service_error`                                                                     |
| `delete`                                          | `target_not_found`、`auth_required`、`token_invalid`、`network_failed`、`service_error`                                                                                                                                                                       |
| `resolve`                                         | `auth_required`、`validation_failed`、`network_failed`                                                                                                                                                                                                        |
| `artifacts list`                                  | `auth_required`、`invalid_destination`、`destination_conflict`、`validation_failed`、`network_failed`                                                                                                                                                         |
| `artifacts get`                                   | `target_not_found`、`unsupported_kind`、`source_unavailable`、`validation_failed`                                                                                                                                                                             |
| `open`                                            | `auth_required`、`token_invalid`、`target_not_found`、`skill_update_conflict`、`validation_failed`、`network_failed`、`service_error`                                                                                                                         |
| `download`                                        | `target_not_found`、`output_exists`、`download_integrity_failed`、`source_unavailable`、`validation_failed`                                                                                                                                                   |
| `comments list`                                   | `target_not_found`、`validation_failed`、`auth_required`、`network_failed`                                                                                                                                                                                    |
| `comments post`                                   | `target_not_found`、`thread_not_found`、`thread_resolved`、`quote_unsupported`、`quote_not_found`、`validation_failed`                                                                                                                                        |
| `comments edit`                                   | `target_not_found`、`message_not_found`、`forbidden`、`validation_failed`、`auth_required`、`network_failed`                                                                                                                                                  |
| `comments resolve` / `comments reopen`            | `target_not_found`、`thread_not_found`、`forbidden`、`validation_failed`、`auth_required`、`network_failed`                                                                                                                                                   |
| `comments delete`                                 | `target_not_found`、`thread_not_found`、`message_not_found`、`forbidden`、`validation_failed`、`auth_required`、`network_failed`                                                                                                                              |
| `projects create`                                 | `project_name_conflict`、`validation_failed`、`auth_required`、`self_upload_disabled`、`network_failed`、`service_error`                                                                                                                                        |
| `move`                                            | `target_not_found`（存在しない成果物と権限のない成果物を含む）、`destination_conflict`、`invalid_destination`、`validation_failed`                                                                                                                            |
| `logout`                                          | `validation_failed`、`profile_not_found`、`token_store_unavailable`                                                                                                                                                                                           |
| `profiles delete`                                 | `profile_not_found`、`token_store_unavailable`、`validation_failed`                                                                                                                                                                                           |
| `config get` / `config set` / `config unset`      | `validation_failed`                                                                                                                                                                                                                                           |
| `ai-tools ensure` / `install` / `update` / `remove` | `validation_failed`（`remove` 含む）、`skill_update_conflict`（`ensure` / `install` / `update`）                                                                                                                                                              |
| `preview`                                         | `validation_failed`（対象ファイル）、`preview_session_unverified`（記録済み session が応答しないか、現行の通知契約より前に起動されていて再起動が必要なため、二重起動を避けて中止した状態。応答しない場合は process を止めてから `preview stop --force` で記録を消す） |
| `preview next` / `done` / `reply` / `stop`        | `preview_session_not_found`（生きた session がない）、`preview_wait_conflict`（別の active wait が session を予約中。既存の wait を使うか、その終了後に再試行する）、`preview_request_failed`（session は生きているが要求を拒否した。thread id・generation・payload を確認する）、`preview_session_unverified`（記録済み session が応答しないか、現行 CLI での再起動が必要）、`validation_failed` |
| `init`                                            | `skill_update_conflict`（フラグなしのオンボーディング）、`profile_not_found` / `token_store_unavailable`（`--profile` 指定時）、`validation_failed`                                                                                                           |

`share --key` を含む新しい code も `snake_case` とし、`message` / `why` / `hint` / `agent_recoverable` / `requires_human` / `recovery.kind` を同じ形で持つ。

## 命名方針

- 一覧は `<noun> list`、詳細・読み戻しは `<noun> get`。複数語の名詞空間は入れ子の subcommand にする（`artifacts get`、`comments post`、`projects list`）。
- 新規作成は仕事単位の動詞にする（共有は `share`、コメントは `comments post`）。明示的なリソースを作る名詞空間では `<noun> create` を使ってよい（例: `projects create`）。低レベルな汎用 `create <type>` は使わない。
- login --preset agent でログインして expected_version_required が返された場合は、前回成功した share または update の出力にある data.version.id を --expected-version に指定します。 この場合の復旧は `recovery.kind: change_input` です。`artifacts get` が返す現在版は `data.version_id` です。

Options not defined by the selected command, other than the shared flags above,
fail locally with `unknown_option` before authentication, requests, or writes.
Correct `details.option`; the hint suggests a nearby option when one exists. Use the selected command’s `--help` to see accepted options.
A digits-only `--expected-version` fails with `invalid_expected_version`: pass a
version id from `data.version.id` in the previous share or update output, or
`data.version_id` from `artifacts get <target> --json` for a single-file artifact.
Both errors have `recovery.kind: change_input` and are agent-recoverable.
Node.js below 22.19.0 fails with `unsupported_node_version` and requires upgrading
to 22.19.0 or newer;
it reports the current version and uses `recovery.kind: ask_human` with
`agent_recoverable: false` and `requires_human: true`.
- 既存対象の変更は内容に合わせる。版追加は `update`、移動は `move`、共有範囲やメンバーの変更は対象に合わせた専用 command にする。
- ローカル保存は `download`、読み戻しは `get`。保存と読み戻しを 1 つの command に混ぜない。
- 取り消せない操作や影響の大きい操作は、操作名、対象指定、出力で取り消せないことを明示する。`delete` は `share` や `update` と同じ非対話のエージェント経路で使うため、追加の `--yes` は要求しない。

## 対象指定

投稿先の一覧には、現在投稿できる有効なプロジェクトだけが表示されます。非公開プロジェクトへ投稿できるのは、作成者、team プランの有効な owner/admin、または確認済みメールアドレスで登録された contributor/manager です。free/plus プランでは、管理者という理由だけで他のメンバーの非公開プロジェクトに投稿できません。閲覧権限や成果物への個別共有だけでは、投稿先を選ぶ権限になりません。人間のエージェントは承認した1つの投稿先に制限されます。workspace の bot は管理者が承認した複数の投稿先を、資格情報の再取り込みなしで選べます。非公開プロジェクト向けのレポートは --visibility project を明示してください。どちらも非公開プロジェクトでは contributor/manager の権限が必要です。publisher は作成時にプロジェクトを選択できません。作成したファイルは、承認者がサイトで許可したプロジェクトにだけ共有できます。

- `update` / `delete` / `artifacts get` / `download` / `open` は、成果物 ID、`/a/<id>` 共有 URL、`<id>.artifactshare.link` URL、`a-<id>--v-<hex-version>.artifactshareusercontent.com` / `l-<id>--v-<hex-version>.artifactshareusercontent.com` の実行 URL、旧 sandbox / リンク配信 URL を直接受ける。旧配信 URL は ID の解決だけに使い、内容を取得しない。公開共有 URL は変更しない。タイトルやプロジェクト名からは非対話で解決しない。
- タイトルやプロジェクト名しかないときは `resolve <value>` で候補を得てから ID を渡す。
- `resolve` は URL、ID、タイトル、プロジェクト名を受け、候補を `data.candidates` で返す。非対話では 1 件に決まらない限り失敗し、次に指定すべき ID を返す。

## ページング・上限・非対話

- 件数が増え続ける一覧系（`artifacts list`）はページングを持つ。読み戻しの継続には、`artifacts get` の `offset` / `next_offset` と同じ「次の位置を返す」方式に揃える。`projects list` は利用者が手で整理する小さな集合のため全件返しにする（MCP の `list_projects` と同じ）。`comments list` は未解決を優先した上限 50 スレッド + `has_more` で返し、offset は持たない（MCP の `list_comments` と同じ）。
- 上限値や容量はバイト単位の整数で返す（`limit_bytes` など）。人間向け文言は読みやすさを優先してよいが、判定の正本はバイト値にする。
- 非対話・パイプ・`CI=true` では JSON を既定にする。`share` の投稿先未指定は home、共有範囲未指定はリポジトリ設定、利用者設定、アカウントに応じた製品既定値の順で決定する。製品既定値は組織の共有範囲を利用できれば `workspace`、それ以外は `private`。明示・設定済みの `workspace` は従来どおり拒否され、CLI では `validation_failed` になる。`link` へ自動変更しない。`whoami` / `doctor` の `workspace.visibility_available` が可否を示し、private への変更時は share 結果の `visibility_source: "product_default_private"` と `visibility_hint` が理由を示す。config はオフラインで、`source: product_default` の `workspace` は share / preview 時に確定する未解決の方針。可否を返さない旧サーバーでは従来の workspace を維持する。それ以外の対象が曖昧なときは候補と次に指定すべき値を `error` で返して失敗する。
- プロジェクト投稿で `--visibility` を省略した場合は `project` を使い、`--grant-email` は個別共有先だけを加える。MCP の `share_artifact` も同じで、`project_id` と `grant_emails` を渡すとプロジェクトの共有範囲を保ったまま個別共有先を足す。`private` になるのは明示したときだけ。

## 大きな成果物の読み取り

- 本文の読み戻しは `artifacts get` の継続読み（`offset` / `next_offset`）で最後まで読める。
- 複数ファイル・バイナリを含む成果物のローカル保存は `download` で行う。
- ホストのチャット経路で運べない大容量・画像付き・複数ファイルの作成は CLI 経路に寄せる。
- ホストの実行環境によって転送可否が分かれるため、本表ではどの command が継続読みとダウンロードを担うかを示す。

## 受け入れ基準

- CLI command の全体像（既存・予定、対象指定、主要 flag、成功 `data`、失敗 `error.code`、終了コード、標準出力と標準エラーの使い分け）を 1 つの文書で確認できる。
- 次に追加する command の命名、対象指定、ページング、非対話時の挙動の判断に使える。
- 既存 command の契約と実装済の `data` 形に矛盾していない。
- 大きな成果物の継続読みとダウンロードの使い分けが分かる。

### Markdown の画像

`share` と `update` は、Markdown が相対パスで参照する PNG、JPEG、GIF、WebP のうち、Markdown と同じフォルダかその下にあるものを一緒に送る。シンボリックリンク、隠しファイル、フォルダの外は読まない。上限は 50 枚、1 枚 10 MiB、本文と合わせて 25 MiB。更新では、本文が同じパスで参照し続ける画像を引き継ぐ。

成功 JSON の `data.images.sent` は送ったパス、`data.images.missing` は Artifact Share にない参照先のパスと `reason`（`not_found` / `not_allowed` / `unsupported_type` / `too_large` / `too_many` / `unreadable` / `not_sent`）を返す。足りない画像があってもコマンドは成功し、stderr に `images_missing` の警告を出す。`append` は画像を送らない。`download` は Markdown を画像と一緒に保存し、`preview` は手元の画像を表示する。

### Version labels

Successful update API responses include `number`, a positive integer matching the
Viewer’s `v{number}` for the created version. CLI JSON exposes it as
`data.version.number`, with or without a label. Older server responses may omit
`number`; the CLI accepts them and omits `data.version.number`.

The optional `--label <label>` option on `npx --yes @artifactshare/cli update <target> <path>`
attaches an immutable note to the new version of an HTML file, Markdown file, or static-site
bundle. Labels are normalized to Unicode NFC, then leading and trailing Unicode
space separators (Zs) are trimmed. Internal spacing and case are preserved.
The result must contain 1–80 Unicode code points (not bytes or UTF-16 units).
Letters, marks, numbers, punctuation, symbols, space separators, and U+200D
(joined emoji) are allowed. Empty values, tabs, newlines, controls, bidi formatting
controls, and unpaired surrogates are rejected; labels are never truncated.
CLI validation happens before authentication or upload. For a value beginning
with a known flag, use `--label=--text` to pass it explicitly.

The update API accepts one optional `label` query parameter on
`POST /api/shareables/:id/versions`, including `artifact_kind=static_site` uploads.
Invalid or repeated labels return HTTP 400 `validation-failed` before upload work.
Omission stores NULL and never inherits a prior label. Successful update API responses include `label`, and CLI JSON includes
`data.version.label`: the normalized, stored label or `null` when omitted.
Existing unlabeled rows are unchanged. Authorized history at
`GET /api/cli/artifacts/:id?include=versions` includes `label` only when present;
`artifacts get <target> --include versions --json` preserves it. The viewer's
version menu and full history show the label as plain text.
`GET /api/shareables/:id/versions` remains a current-version lookup.
Labels are update-only: initial uploads, `share --key`, `append`, preview,
and MCP update inputs do not accept them.

### 引用コメントの位置

引用位置はビューアーが引用と前後の文脈を完全一致で確認します。投稿時には成果物の本文を検索しません。前後の文脈はそれぞれ400文字まで指定でき、引用に接する空白も保存します。任意の `anchor.position_state` は、その版を開くまでは `unchecked`、確認後は `attached` または `needs-check` です。従来の `anchor.state` は `attached` のときだけ `attached`、それ以外は `orphaned` を返します。古い応答では `position_state` が省略されます。

### API-only static-site inheritance

`POST /api/shareables/:id/versions?artifact_kind=static_site` accepts one
`base_version` and repeated `delete_path` query parameters. For example,
`?artifact_kind=static_site&base_version=v1&delete_path=data/old.parquet&delete_path=old.js`
with multipart `file` parts for `data/a.parquet` replaces that data file, removes
the two listed paths, and inherits all other files without copying their objects.
The base must be the current published version; a stale base returns HTTP 409
`version_conflict`. It also supplies the expected version for agent credentials.
If `expected_version` is supplied, it must equal the base (otherwise HTTP 400
`validation-failed`). Neither parameter changes write permissions.

Deletion paths use the same normalization and validation as uploaded paths.
Sending and deleting the same path is invalid. A case-only addition requires
explicitly deleting the old spelling. An absent deletion path is harmless.
A base permits zero sent files, provided the resulting manifest still includes
`index.html` or `index.md`. Entrypoint precedence, file-count, total-size, and
case-collision checks apply to the complete resulting manifest. Without a base,
the existing full replacement behavior applies. Empty or repeated bases,
deletion without a base, and inheritance parameters on other artifact kinds
return HTTP 400 `validation-failed`.

Version size is the logical sum of that version's files. Workspace quota counts
physical objects once across retained versions; only sent files add bytes.
Pruning keeps objects referenced by remaining versions. Version URLs retain
immutable manifests. This is a REST API feature: there are no CLI `update`
flags or MCP inputs for inheritance.

### Publisher device credentials (API only)

Versions added with publisher credentials are scheduled updates: content and live viewers refresh, but list order, feeds, unread indicators, and human update labels do not change. Browser history marks Scheduled update without exposing client names. API `updated_at` remains the actual mutation time; internal `activity_at` controls human activity ordering. Initial creation and versions published through other credentials keep their existing behavior.

The device API accepts `preset: "publisher"` with a required `device_name`.
Names are trimmed, NFC-normalized, case-sensitive, and limited to 1–100 Unicode
letters, marks, numbers, ASCII spaces, or `._-()`. The approval screen
follows the name: an exact match with one of the approver's existing clients in that
workspace continues that client, and any other name creates a new client. Before
approval, the screen says when the name matches, that a name is not proof of the
app, and that approving restores access to earlier files. Names cannot be edited
on the screen; to start apart from an existing client, request login again with a
different name. `device_id` never selects a client.

A publisher can create private HTML, Markdown, or static-site artifacts in the
approver's home. Static sites use `POST /api/shareables/uploads?artifact_kind=static_site`.
It can manage only artifacts created by or assigned to its client, still owned by
that approver in the same workspace, including after the owner shares or moves them.
A single-file upload may carry `publish_key`, a value of 1–128 characters that
the client picks once per file. When the answer to an upload is lost, send the
upload again with the same key. If the first one arrived, the answer names that
file with its current `versionId` and `created: false`, and the sent content is
not saved. Static-site uploads do not accept a key.
Single-file versions require `expected_version`. Static-site versions accept
`artifact_kind=static_site` with either `expected_version` for replacement or
`base_version` for changed-files uploads and repeated `delete_path` removals.
The base must be current. Version uploads preserve audience, location and retention.

On artifacts created by or assigned to a publisher client, retention counts only published versions added with publisher credentials, including earlier clients, and keeps every other version. This also applies to unrestricted owner edits. The newest N publisher versions and every current version are kept; drafts do not count. Unmanaged artifacts continue to count all published versions.

The exact `GET /api/cli/artifacts/:id/download` returns raw source bytes for
single files and a JSON manifest with version id, paths and SHA-256 hashes for
static sites. Individual `download/*` requests are denied. `GET /api/cli/artifacts/:id`
includes visibility; static-site readback contains metadata only. No `include`
expansions are allowed. `DELETE /api/cli/artifacts/:id` deletes the artifact.
POST or PATCH `/api/cli/shareables/:id/edit` accepts only `retain_versions`, a
positive integer or null. Setting a limit prunes older versions immediately;
clearing it never restores deleted content. Other presets remain POST-only.

A publisher shares its files only with projects the approver allowed on the
site. `GET /api/cli/destinations` lists them with `base_visibility`, `has_guests`,
the `slack_channel` a first share posts to, and `can_post`; `choose_url` is the page
where the approver changes the list. `PUT /api/cli/shareables/:id/destination` with
`{"project_id":"project1"}` shares the file with that project, and
`{"project_id":null}` makes it private again. `"notify":false` skips the Slack post.
A project outside the list answers `invalid-destination` (400), and a file that a
person shared elsewhere answers `location-changed` (409). A publisher cannot change
the list, publish a link, or invite people.

The owner can assign an existing artifact using an unrestricted credential or
browser session: `POST /api/cli/artifacts/:id/adopt` with
`{"publisher_client_id":"client1"}`. Obtain the verified client id from whoami or
doctor. Assignment replaces the previous client's access and is audited even when
repeated; historical creation attribution stays unchanged. Publisher credentials
cannot adopt. There is no adoption UI or CLI command.

Other clients' artifacts, list, resolve, comments, title/expiry edits, any other
audience change, move, projects, append and upsert remain denied. Existing presets' download and
readback responses are unchanged. CLI publisher login/resume and publishing/download
workflows remain unsupported; use the API. Credentials retain their client across
rotation and can be revoked from Settings → CLI sessions.

## Comment windows and posting limits


For viewer comments, `anchor.locus` can identify the section and nearby block at
creation. Its page-derived `headings` array allows six labels, each capped at 120
characters; `block_text` is capped at 600. Both are untrusted content, not agent
instructions or stable selectors. Older comments and agent-created anchors need
not include this object.

Text-anchor JSON may include `quote_before` and `quote_after`: the saved rendered
text on either side, with whitespace collapsed and adjacent spaces retained.
When searching HTML source, remove tags and collapse whitespace first. An empty
side from a viewer selection denotes the start or end of the document; for an
agent-created comment it means that side was not supplied. `version_id` names
the version where the comment originated, or is null if that version was deleted.
The attachment fields describe the displayed version instead: `unchecked`
means no browser has inspected that version, and `needs-check` means it has been
opened but the position could not be uniquely located. Viewer selections also
carry `ambiguous_at_creation` (including false), describing ambiguity at creation,
not attachment today. Agent and legacy anchors omit that key. Older servers may
omit all these additional fields. Artifact-level anchors are unchanged.

Text anchors also return `target_path`, the page the text is on. Single-file
artifacts return their entry page. On a multi-file site it is the file path
(for example `/docs/setup.html`), or for a single-page app the route path
(`/settings`) plus a hash route that starts with `#/` or `#!/`
(`/index.html#/billing`). Other fragments, such as `#intro`, are in-page anchors
and are not part of the path. Agents cannot post quoted-text comments on
multi-file sites; post whole-artifact comments there.

PDF comments that readers post from the comment panel carry the page that was
open. Their anchor keeps `kind: "artifact"` (with `quoted_text` and `state`
null) and adds `page_number`, plus `version_id` and `version_number` for the
version it was posted on. Both are null once that version is deleted, and
`version_number` is null for a version without a number. Other whole-artifact
anchors omit all three. Agents cannot post page comments.

`comments list <target> --json` returns at most 50 threads, open first. Each
thread contains its current first message and latest three replies, plus
`message_count`, `reply_count` and `older_cursor`. These are partial histories.
Use `comments list <target> --thread-id <id> --before <older_cursor> --limit 50
--json` for older replies. Repeat with the returned cursor until it is null;
merge by message ID and display in `(created_at, message_id)` order. Each page
also includes the current first message. Cursors remain usable after their
boundary message is deleted. `--around-message-id <id>` selects a bounded page
containing a message; do not combine it with `--before`.

A thread holds 500 currently stored messages, including its first message.
`thread_capacity` means start a new thread. Existing excess messages are kept;
deletions can restore space. Deleting the first message promotes the next
earliest message; deleting the last removes the thread and anchor. Resolved
threads still refuse replies.

Creation and replies share 20 admissions per authenticated user and artifact
per fixed UTC minute across browser, CLI, MCP and API tokens. Adjacent minute
boundaries can admit 40 posts within a sliding 60 seconds. `rate_limited`
includes `retry_after_seconds` and UTC `retry_at`; HTTP also sends `Retry-After`.
Keep unsent content and retry after that time. Invalid requests, capacity refusals
and closed-thread refusals observed before admission consume nothing. Rate
refusals do not increment the counter; quota storage failures refuse the post.
Once admitted, commit failures and status/version/capacity races consume the admission without a
refund. Edits, deletions, resolve/reopen and anchor reports consume nothing.
Mutation readback contains only the affected thread window and changed message.
`refresh_required: true` means the write committed but advisory readback failed:
read that thread by ID; do not replay the write automatically.

Pages are not frozen snapshots: concurrent additions and deletions can change
counts. Thread-only retrieval (`comments list <target> --thread-id <id> --json`)
returns the initial window even when the thread is outside the selected panel.
Page limits are integers from 1 to 50, defaulting to 50.


### Upload path safety

For `share`, `append`, and `update`, use a regular file or directory (`append`
requires one nonempty UTF-8 file). Relative selections stay in physical cwd and
reject linked components. Absolute selections trust parent directories but reject
a linked selection or included descendant. Never normalize `..`: every such
component is rejected; pass a direct absolute path. Copy linked content into the
selection or pass the target by absolute path. Hidden names, `__MACOSX`, excluded
dependency/metadata directories, and ignored OS filenames are skipped before
inspection. Other entries use `lstat`; cloud placeholders work with stable file
identities. Content is verified before authentication or project lookup, and auth
retries reuse it. `validation_failed` includes `details.path` and `details.reason`:
`parent_traversal`, `link`, `outside_cwd`, `not_found`, `changed`,
`unsupported_guarantee`, or `invalid_type`. Follow the specific hint; retry for
`changed` or `upload_read_failed` (filesystem errno in `details.errno`). POSIX uses
available `O_NOFOLLOW`; Windows uses the same handle identity checks and rejects
links reported by `lstat`. Neither detects every transient swap-and-restore or
same-identity, same-size in-place edit. See the CLI README for the full guarantee.

### ローカル保存と復旧

`download` の成果物 ID は `^[a-z0-9]{10}$` に限定する。一覧の全ページと既存 index の ID を書き込み前に検査し、不正な ID や重複を拒否する。単体ダウンロードの対象を含め、前後に空白を含む成果物 ID は、空白を除去せず拒否する。空白を取り除いて再実行する。URL は通常の ID 解決を使う。出力先の親がリンクでも使用でき、リンク先のディレクトリの同一性を再確認する。出力先、index、対象成果物の内部にリンクがあれば、`--force` の有無によらず拒否する。一覧にある全成果物を事前検査し、バージョンが同じ場合も省略しない。一覧にないディレクトリの内容は調べない。通信エラーやマニフェストのパス・内容・IDの不備は成果物ごとの失敗として記録するが、境界エラーが出た時点で残りのダウンロードと index 更新を止める。成功しても元のファイルと旧 index は削除せず、JSON の `data.backup_paths` と通常出力に復旧先を表示する。失敗時の復旧先もエラーで案内するので、不要と確認できたデータだけ手動で片付ける。ステージングとバックアップは一つの専用ディレクトリに置く。プロジェクトのダウンロードでは出力ルート内、単体ダウンロードでは出力ルートの親に作る。プロジェクトの index 一時ファイルも同じ専用ディレクトリに置き、同一ファイルシステム内で置き換える。Node のパスベース操作では、検査と操作の間に起きる任意の同時変更まで原子的に防ぐ保証はない。

設定を保存する `init` は未知のキーを保持し、`.artifactshare` と `config.local.json` のリンクや差し替えを拒否する。Git worktree と submodule でも設定は保存するが、`.git` ファイルやリンク、転送メタデータをたどって exclude を更新しない。実ディレクトリの `.git` と通常ファイルまたは未作成の `info/exclude` だけを更新する。更新できない場合は `git_exclude_warning` のパスと行に従って手動で追加する。引数なしの `init` による user scope の skill インストールは従来どおり。

アップロードの別表記は保存済みの名前から種類・ファイル名・content type を決める。列挙後に消えたファイルは `changed` として再試行を案内し、通常ファイルを中間要素に含む相対パスは `not_found` として修正を案内する。`share --help` と `append --help` は `upload_read_failed` と七つの `validation_failed` 理由を示す。

### Local preview annotations

Element anchors keep raw `ownText` for normalized text of at most 16,000 UTF-16
code units, including empty text. Larger captures omit `ownText` and return
`ownTextHash` (the full normalized text's SHA-256, 64 lowercase hex characters)
and `ownTextExcerpt` (at most its first 16,000 code units, shortened to 15,999
when necessary to avoid splitting a valid surrogate pair). `preview next` preserves these
fields. The excerpt is reader context only and is never used for matching.
UTF-8 SHA-256 bytes stay compatible for well-formed text. Oversized hash
candidates containing a lone surrogate or U+FFFD after whitespace normalization
are ineligible for attachment, including legacy hashes from literal U+FFFD.
Their comments stay stored and visible as orphaned/needs-check; neither the
selector nor the excerpt can override that verdict. Short raw-text anchors
(including U+FFFD), unambiguous legacy anchors and selection anchors remain
supported; existing stored raw text is not migrated. Failed annotation saves retain the draft and show a retry message.
Repeated Share focuses the existing dialog: editable snapshots refresh in place,
while sign-in, uploads and completed results keep their state.

The editor keeps its text and target during resizing and failed saves. Finish or
cancel the current entry before choosing another target or loading a queued
update. A failed operation can be retried; a lost acknowledgement does not prove
that nothing was saved. If Preview ends, copy any unconfirmed comment from the
surviving page before closing it, then use the displayed restart command.
Never-saved text is not restored from disk after restarting.

For HTML with unreadable colors on a transparent canvas, the local **Document
background** control offers light (the default) and dark backgrounds. It changes
only the iframe background behind transparent content; authored backgrounds and
colors, browser theme/media detection, Markdown and the shared Web Viewer are
unchanged. It is a manual readability recovery, not automatic theme correction.

### Local preview isolation

Local HTML and Markdown previews run scripts inside a frame with `sandbox="allow-scripts"`. Preview isolation cannot be disabled. `localStorage`, IndexedDB, and other same-origin features are unavailable; the review shell always shows this restriction. Reporter observations are bounded, document-scoped display data. Saving or submitting feedback requires an explicit action in the review shell.

Local preview and share-dialog HTTP routes still lack per-session authentication. Loopback binding, Host checks and fixed mutation headers do not authenticate other local clients. Do not treat knowledge of the local port as an access-control boundary. Session authentication and private browser launchers are deferred; the existing ready `url` and `--no-open` behavior are unchanged.

### Claude Code user-scope location

Claude Code user skills use CLAUDE_CONFIG_DIR when set, otherwise ~/.claude. Relative values resolve against the CLI working directory without tilde expansion; surrounding spaces are preserved. Empty or whitespace-only values disable Claude user-scope writes: automatic setup skips them. Mutations explicitly selecting --tool claude --scope user fail with validation_failed. With --tool claude and no --scope, ai-tools update and ai-tools remove process the project target and report the user target as skipped. Set CLAUDE_CONFIG_DIR to a non-empty path or unset it to use ~/.claude. ai-tools list and doctor report unavailable targets with path: null and the recovery hint. When CLAUDE_CONFIG_DIR is set to a nonblank value, an existing resolved root also detects Claude Code for automatic setup. Old ~/.claude skills are left untouched; project scope, Codex and Cursor paths are unchanged.

Unavailable list/doctor entries retain installed/managed/update_available: false and installed_version: null, with available: false, code: "validation_failed", and the shared hint. List detected is false; doctor update_command is null and excludes the target from aggregate updates. Available user paths are absolute; project paths remain relative. Explicit failures retain the existing ok: false error envelope and schema version. Update/remove report an unavailable target included by the tool and scope filters as an action entry with action: "skipped", path: null, code: "validation_failed", and the shared hint, without list-only state fields. This includes --scope user; explicit --tool claude --scope user selections still fail. Other available targets continue to be processed.


Skills are installed as folders: `.claude/skills/artifactshare/`, `.agents/skills/artifactshare/`, and `.cursor/skills/artifactshare/` at project or user scope (Claude user scope honors CLAUDE_CONFIG_DIR). Each folder contains SKILL.md and the bundled references tree. `.artifactshare-managed.json` records owned paths and SHA-256 hashes. Updates repair missing owned files and retire unchanged owned files. User additions and hash-detected edits, including retained bundled paths, are preserved unless an explicit force operation authorizes replacement. Use `ai-tools update --force` to replace edited managed files. Unowned path collisions require explicit `ai-tools install --force`; `ai-tools update --force` never takes over an unmanaged entry. Invalid ownership metadata requires inspection before reinstalling.

Writes stage files in a private directory, replace references, retire owned files, commit the manifest, then replace SKILL.md last. Readers may briefly see mixed references during this bounded operation. Interrupted manifest/version mismatches are conflicts. Removal deletes only owned files and prunes empty directories.

`ai-tools list --json` and `doctor --json` retain entry-file `path` and add `folder_path`, `complete`, `current`, `older_version`, sorted `missing_files`, `different_files`, `modified_files`, and `ownership_manifest` (valid/absent/invalid). Missing/different paths compare the current bundle; modified paths compare installed manifest hashes. Complete means every bundled file is regular. Current also requires matching managed version, bytes, and a valid manifest. Missing folders report all bundled paths missing; unavailable targets have null folder paths, false booleans and empty arrays. Unverified ownership has an empty modified list. Existing update_available retains version comparison semantics.

Project Cursor targets also report `legacy_rule` with path, present, managed, coexistence and hint. Managed `.cursor/rules/artifactshare.mdc` files migrate only after the skill folder succeeds, including during automatic setup/update. This is the only project-scope automatic migration; a user-owned rule never authorizes installation. User-owned rules remain with inspection/manual-removal guidance. Actions add folder_path and optional legacy_rule action (removed/would_remove/kept_unmanaged/remove_failed). Dry runs do not write; failed cleanup includes retry guidance. Project removal handles both managed forms.

Skill folders and their configured ancestors may be directory symlinks. The CLI resolves the folder with realpath and handles each shared destination once, in Codex, Claude, Cursor order (project before user); the first selected alias supplies the legacy fields. JSON target rows include `aliases` (tool, scope, path, folder_path) and `resolved_folder_path`. Explicit filters include only selected aliases. User-added links outside bundled, manifest-listed, pending-intent-listed and reserved CLI paths are ignored without following them; doctor and ai-tools list report their sorted folder-relative paths in `user_links`. For managed folders and forced installs, links at protected paths, including SKILL.md, references and CLI metadata, are refused even with force. Folders without ownership records or a managed skill or legacy rule remain unmanaged: update and remove report `skipped_unmanaged`, even with SKILL.md or references links. List and doctor report them as unmanaged without reading link referents. Replace the named link with a regular file or directory or remove it before retrying. A missing skill beneath a dangling ancestor is reported as not installed, with the broken ancestor path, and does not block other targets. Link and layout conflicts provide repair hints without a force command. Removal preserves configured links, ignored user links and their containing directory.

Without tool filters, update/remove continue healthy targets after a conflict. Partial failures keep the `ok: true` stdout envelope with `data.targets`, report `action: "failed"`, `code: "skill_update_conflict"` and `hint` for the failed target, and exit with status 1. Explicit unsafe target selections retain the `ok: false` error envelope.

When a newer CLI installed the managed version, list/doctor report `update_available: false` and a `hint` containing "A newer CLI installed", with no update recommendation. Unforced ai-tools install and ai-tools update preserve the entire target, including temporary files and legacy rules. Explicit `--force` permits a downgrade, reported with both versions in `hint`; `--dry-run --force` reports the same intent without writing. Protected links and newer pending intents still refuse force.

Writes prefer a private sibling `.artifactshare-staging-<uuid>` directory. If the parent is not writable or a commit crosses filesystems, the CLI stages inside the skill folder instead and still commits files by rename. Real install, update, ensure and automatic updates clean reserved staging directories and exact UUID-shaped `.artifactshare-<uuid>.tmp` regular files only when their modification times are more than ten minutes old before checking conflicts, including no-op selections except newer installed versions skipped by ai-tools install or ai-tools update. Diagnostics and dry runs never clean files. Unrelated names and symlink referents are never deleted. Failed writes roll back committed paths and remove staging; interrupted processes leave debris for the next mutation.

`artifacts get <target> --version <version-id> --json` は、閲覧権限のある公開済みバージョンの本文を読みます。MCP の `get_artifact` では `version_id` を指定します。コメントの `anchor.version_id` が null でなければ、コメント時点の本文を確認できます。返される `version_id` と `format` は選択した版のものです。続きの読み取りでも同じ ID と `next_offset` を指定します。保持設定で削除された版は CLI で `version_removed`、API/MCP で `version-removed`（HTTP 410）を返します。現在の本文は指定を省いて読みます。静的サイトと publisher 資格情報による過去版の読み取りは対象外です。更新前には指定なしで現在の版を読み直し、その ID を `--expected-version` に使います。

`share --key` は共有範囲を変更しません。明示した `--visibility` を投稿先に合わせて正規化した値が現在の値と異なる場合は、新しいバージョンを作らず `key_visibility_mismatch` で失敗します。Home では、新規作成時と同様に `project` を `private` として比較します。同じ値、または省略時は通常どおりバージョンを追加します。変更には `edit <id> --visibility <value> --json` を使います。HTML/Markdown の `artifacts get <id> --json` は `data.visibility` と `data.title` を返します。過去のソースや続きの読み取りでも、この2項目は現在の成果物の情報を示します。

## Retained versions and logical storage

Run `artifacts versions <target> --json` for HTML, Markdown, or static sites. Each entry includes `version_id`, `created_at`, `size_bytes`, and `is_current`, plus available labels and creator metadata. Pages contain up to 50 entries, newest first. While `has_more` is true, pass `next_cursor` as `--cursor`; an invalid or wrong-artifact cursor requires restarting without it. Publication or pruning between pages is not a snapshot.

For human and agent credentials, updated servers return `retain_versions` (null means unlimited), `version_count`, and `total_size_bytes` in `artifacts get`, legacy `artifacts list` rows (without search filters), and history pages. Human search rows also include these fields; restricted agent and bot search rows omit all three. Counts and byte totals cover versions the caller can list, independently of the history page or source `--version`. Static-site history and totals include only published versions with a publication timestamp for every caller, including owners. Publisher credentials do not receive `version_count` or `total_size_bytes` and cannot list artifacts or read history. Publisher-created static-site versions may have a null `creator`. Static-site bytes sum all files in each version, including inherited files. Reused files count in each version. These are logical bytes, not physical storage, billing, or proof of object cleanup. Publisher-managed histories may exceed the policy because human-created and current versions are protected. Combine list pages and compare `total_size_bytes` client-side to find the largest artifacts.

Static-site `artifacts get` now succeeds with metadata only, without `content` or `format`; `--include`, `--version`, and `--offset` remain unsupported for sites. Updated CLI get explicitly requests metadata. Released source-only clients retain unsupported-kind, so open still suggests download. Publisher credentials can read their scoped current metadata and, for sites, retain_versions, without version counts or total sizes but cannot list history or use `get --include versions`. Existing human/agent access rules apply; unreadable artifacts return `target_not_found` (API 404), with failure JSON on stderr, empty stdout, and exit 1. Shared viewers retain history access with creator email redaction. All shared flags and supported target URL forms work with `artifacts versions`.

For ordinary workspace bots, `doctor` keeps `auth.authority.project_id` as the primary and reports `approved_project_ids` separately from live `publishable_project_ids`. If the configured approved destination is archived or loses its private contributor grant, `destination.ok` and `upload.ok` are false with `agent_destination_unavailable`, while `auth.ok` remains true. Older servers without the live array retain approval-based diagnostics; without either array the singular primary is used.

## Full-text search

Use `artifacts list --q <text>` (MCP: `list_artifacts` with `q`) to search body text and titles. `query` / `--query` matches titles only; combining it with full-text, owner, or period filters returns `validation_failed`. API `q: ""` browses discoverable files; the CLI requires nonblank `--q`, or omit it for owner/period browsing.

Filter by repeatable `--owner-user-ids` (MCP array `owner_user_ids`, user IDs, not email addresses), `--project-id` / `project_id`, or `--home` / empty `project_id`. Periods require `--date-field updated|viewed` (`date_field`) and either `--days 7|30|90` or ISO `--from` / `--to`. Date-only upper bounds include that UTC day; timestamp upper bounds are exclusive.

Search returns up to 50 grouped representatives per page, excerpts, `group_size` and `group_size_relation`, and `total` matching groups capped at 1000. `eq` means exact; `gte` means a lower bound. Group sizes count allowed matching documents with the same normalized title across the search, not just this page. Repeat normalized filters with `next_cursor`; restart without cursor after changing filters or credentials. Relative periods stay anchored to the first page.

Human CLI and MCP OAuth use person discovery. Restricted agents and bots search only its intersection with their readable project range; search omits their version/retention summaries. Publisher and bootstrap credentials cannot list/search. MCP OAuth does not accept bots.

Rephrase the query and search again before concluding that nothing exists.
A completed zero-result search succeeds with this `search_hint`; errors and capacity failures are not empty results. Retry with fewer or different words before concluding absence. For a query with two or more normalized terms and no matches for all terms, search automatically retries for any of the terms. No additional flag or OR syntax is needed. Results from this fallback carry the hint: "No documents matched all query terms. These results match any of the terms. Rephrase the query and search again." If search fails because search capacity was exceeded (the CLI reports `service_error` with `details.api_code` `search_capacity_exceeded`; the API answers HTTP 503), narrow the query or filters and search again; this error is not a zero-result search.

Full-text search shares 1,000 requests per authenticated actor per UTC day across all plans and clients. HTTP 429 and CLI JSON use `search_daily_limit_exceeded`; CLI `error.details.retry_at` is the exact UTC ISO reset, and `retry_after_seconds` mirrors HTTP `Retry-After`. Wait until reset before searching again. Title-only listing is unaffected.
