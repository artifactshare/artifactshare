# 公開製品開発の現行制約

公開リポジトリで製品コードを変更するときに参照する判断基準です。
領域ごとに「機械検査で強制済み」「人が判断する現行規則」「復元しない事項」を分けて整理しています。

## Analytics

- **機械検査で強制済み**: `apps/web/app/lib/analytics/events.ts` でイベント名、イベントごとのパラメーターキー、カスタムディメンションの対応を閉じた型で定義しています。lint は、許可された送信経路以外からの `gtag` と `dataLayer.push` 呼び出しを拒否します。
- **人が判断する現行規則**: 利用者の行動に関わる変更では計測への影響を確かめ、`apps/web/app/lib/analytics/events.ts` の定義と全送信経路を同じ変更でそろえます。管理設定を変えるスクリプトがリポジトリ内にある場合は、そのスクリプトも同じ PR で更新します。
- **復元しない事項**: 現行実装に該当がない分析基盤の手順は復元しません。

## 依存管理

- **機械検査で強制済み**: CI の frozen install と `scripts/workflow-policy.test.mjs` が lockfile との一致を検査します。
- **人が判断する現行規則**: `pnpm-workspace.yaml` の `minimumReleaseAgeExclude` を編集するときは、除外する理由を確認します。依存関係を変更したら lockfile を再生成し、`pnpm install --frozen-lockfile` で再現できることを確かめます。
- **復元しない事項**: 現行実装に該当がないビルドシステム固有の規則は復元しません。

## D1 と SQLite

- **機械検査で強制済み**:
  - スキーマとマイグレーションの整合は `apps/web/check-schema.mjs`、危険なマイグレーション操作と新しい `PRAGMA foreign_keys` 設定は `apps/web/check-migrations.mjs` が検査します。スキーマの基準ファイルは `apps/web/db/schema.sql` です。
  - マイグレーションの 4 桁番号も `apps/web/check-migrations.mjs` が検査します。番号のない名前、重複した番号、欠番のいずれも、該当ファイルを名指しして落とします。同じ番号を足した 2 本の PR は、合成後のツリーを検査するマージキューで落ちます。
  - Kysely プラグインは、クエリビルダーが組み立てた最終の `OperationNode` を実行・コンパイル前に検査し、変数や配列を経由した場合も含めて 6 項以上の compound SELECT と 101 個以上のバインドパラメーターを拒否します。このプラグインは本番 D1 接続とテスト用 SQLite 接続の両方に入れます。
  - `scripts/check-d1-compatibility.mjs` は、本番コードの Kysely 接続にこのプラグインが組み込まれていることを強制し、同じ式に直接書かれた生 SQL・カスタムコンパイル・D1 `prepare`・`join` を AST で検査します（データフローは追わず、クエリビルダーの組み立ては実行時プラグインが検査します）。制限内の compound SELECT は `EXISTS` や raw interpolation を含めて許可されます。
  - Wrangler Test Harness の D1 スイートは、既存の Wrangler 設定から全マイグレーションを適用し、D1 固有の SQL 境界とデータ入りテーブルの再構築を CI で検証します。
  - ユニットテストの SQLite 接続は、アプリケーションコードの `SELECT` がテーブル全体、または特定種別の `activities` の全履歴を読む場合にテストを失敗させます（`apps/web/app/test/whole-table-reads.ts`）。全行を読む必要がある定期ジョブなどは、同じファイルの一覧に理由とともに登録します。よく使われる読み取りクエリがほかのワークスペースのデータ量に左右されないことは、`apps/web/app/d1-tests/hot-query-rows-read.test.ts` で D1 の読み取り行数をもとに検証します。
- **人が判断する現行規則**:
  - 利用者入力による部分一致検索では、50 バイトのパターン上限がある `LIKE`/`GLOB` ではなく `instr()` を使い、入力全文の意味を保ちます。
  - TypeScript の型より先に、スキーマとマイグレーションの `CHECK`・`UNIQUE`・外部キー制約を確認します。`UNIQUE` 列へ重複インデックスを作りません。
  - 既存行をバックフィルするマイグレーションでは、移行時点の値（`now` やその時点の権限・名前）ではなく、元データから導ける値を書き込みます。元データから導けない値は、列が NULL を許すなら NULL のまま欠測として扱います。
  - D1 と SQLite の差異が絡む変更では、constraint error の `cause` 確認と再照会を組み合わせます。メールアドレスの照合には `apps/web/app/lib/grant-emails.server.ts` の `lowerEmail` を使います。D1 とテスト用 SQLite では制約の効き方が異なるため、型検査や SQLite テストが通っただけで互換性を断定しません。
- **復元しない事項**: 公開範囲外の運用手順は復元しません。

## アクセス

- **機械検査で強制済み**:
  - lint ルール `access/no-direct-shareable-read`（`scripts/access-lint-plugin.mjs`）は、テストと `apps/web/app/modules/access` を除く製品コードと Worker が `shareables` を直接読むことを拒否します。例外は関数単位で `management`・`system`・`write` の 3 区分に限り、`scripts/fixtures/access-lint/exemption-baseline.json` から減らす方向にしか変更できません。区分の追加も拒否されます。比較は区分と関数名ごとの数で行うので、関数を別のファイルへ移すときは、表と baseline の両方でパスを書き換えれば通ります。`routes/` と `workers/` の関数は `action` や `loader` のように名前が重なるので、パスまで含めて比べます。
  - `apps/web/app/modules/access/can-open-sql.test.ts` は SQL の `canOpenSql` と TypeScript の `viewerAccessAllowed` がアクセス行列の全組み合わせで一致すること、`open-shareable.test.ts` は `openShareable` の判定が `canOpenSql` と一致することを検査します。一覧が開ける成果物だけを返すことは `apps/web/app/modules/membership/workspace-lists.server.test.ts`・`apps/web/app/modules/organize/project-lists.server.test.ts`・`apps/web/app/services/search/search-lists.server.test.ts` と `pnpm check:access-model`（TLA+）が検査します。`apps/web/app/modules/access/roles.test.ts` は、プロジェクトの役割表の各操作の判定が `effectiveProjectRole` と一致することを検査します。
- **人が判断する現行規則**:
  - 1 件を開く読み取り（成果物ページ、ダウンロード、版、コメント、埋め込み、プレビュー、CLI と agent の 1 件読み取り）は `~/modules/access` の `openShareable` を通します。閲覧者 ID と、`shareables` から始まる select を渡すと、選んだ行と `open`・`denied`・`not-found` の判定が返ります。判定は `canOpenSql` と同じ規則です。
  - プロジェクトを見る、ファイルを置く、他人のファイルに書く、管理する判定は、`modules/access/roles.ts` の役割表を `projectActionAllowedSql` で通します。成果物ごとの公開範囲と共有、ホームワークスペース、Team 管理者のワークスペース権限、agent の絞り込み、アーカイブは、役割表に入れず、別の層として判定します。
  - 一覧は `visibleShareables` に scope（`discoverable`・`owned`・`agent`・`projectChannel` など）を渡して作り、join・select・絞り込みを足すか、`shareables` という名前の派生テーブルとして join します。条件式だけが必要なら `canListSql`、最近見た一覧なら `viewedShareables` を使います。
  - 新しい読み取りを足すときは、まず既存の `openShareable` か scope で表せるか確かめます。表せない規則は `modules/access` に scope か事実（fact）として加え、`can-open-sql.test.ts` か一覧の行列テスト（`*-lists.server.test.ts`）で検査し、判定の形が変わるなら `.claude/skills/verify-artifact-access` のモデルも更新します。呼び出し側に可視性の条件を書き足したり、例外表に鍵を足したりしません。
- **復元しない事項**: `viewerDisplayCheck` と移行中（`migrating`）区分は復元しません。

## React Router と Web UI

- **機械検査で強制済み**:
  - 認証ミドルウェアの割り当ては `apps/web/app/routes/auth-middleware-contract.test.ts`、デザイントークンは `scripts/check-design-tokens.mjs` が検査します。
  - lint ルール `server-module/no-client-value-import`（`scripts/server-module-lint-plugin.mjs`）は、`apps/web/app` のうちクライアントバンドルが辿る `components`・`guides`・`hooks`・`i18n`・`legal`・`lib`・`routes`・`updates`・`viewers` にある非 `.server` ファイル、および `root.tsx` と `entry.client.tsx` から、`*.server` モジュールを値として import することを拒否します。型は `import type`（または specifier の `type`）で書けば通ります。React Router が route として扱うファイル（`root.tsx` と `routes/` の非 colocated ファイル、`routes.ts` が配線する `+<dir>/_layout.tsx`）では `loader`・`action`・`middleware`・`headers` と、それらからしか辿れないモジュール内のコードを許可します。React Router がクライアントビルドから外す範囲と同じ判定で、export 文は specifier と declarator ごとに、どこからも参照されない宣言は残るものとして扱います。route ではない `lib/` や `+` 付きのヘルパーに `loader` を export しても除去されないため、許可しません。サーバーコードを持つ `middleware` と `modules` は対象外です。
  - lint ルール `unused-import/no-unused-imports`（`scripts/unused-import-lint-plugin.mjs`）は、ファイル内のどこからも参照されない import を拒否します。未使用の import は React Router の除去対象に入らないため、`.server` モジュールの未使用 import はクライアントバンドルに残ります。この 2 つで、マージキューの build でしか走らない dot-server 検査を push 前に前倒しします。
  - `pnpm lint` が実行する `pnpm lint:deps`（dependency-cruiser、設定は `.dependency-cruiser.cjs`）は、`import type` も含めて、`apps/web/app` の `lib` から `services`・`routes`・`components`・`modules` への import、`services` と `modules` から `routes`・`components`・`hooks` への import、`components` から `routes` への import、`packages/cli` から `apps/web` への import、`packages/ui` からアプリとほかのパッケージへの import を拒否します。実行時の import の循環も拒否します。`import type` か型の位置の `import()` を経由する循環は許可し、例外の一覧は持ちません。
  - `pnpm lint` が実行する `pnpm lint:unused`（knip、設定は `knip.json`）は、どこからも import されない export・型・ファイルを拒否します。同じファイルの中だけで使う宣言は export しません。ビルドやスクリプトが文字列のパスで読み込むモジュール（dev 専用ルート、viewer と reporter の entry、skill-eval の launcher など）は `knip.json` の `entry` に書きます。`packages/ui` は upstream の構成をそのまま保つため対象外です。exported 関数の推論された戻り値の型に出てくるため TypeScript が export を要求する型だけ、`ignoreIssues` でファイル単位に除外します。
- **人が判断する現行規則**:
  - loader・action・middleware では正規化済みの `url` を使い、生の受信 URL が本当に必要なときだけ `request.url` を使います。
  - hydration 前後で DOM 構造が変わる場合は hydration gate を置きます。CLI が呼ぶ API ルートには Bearer トークン対応ミドルウェアを付けます。
  - 「表示されないこと」を確かめるテストでは、条件を反転した負の対照も実行します。
  - fake timers 下では `Response` の `text()`・`json()`・`arrayBuffer()` が microtask だけで完了すると前提にしません。本文の読み取りに実タスクが必要なことがあるため、`apps/web/app/test/wait-for-real-task-condition.ts` の共通ヘルパーで観測可能な結果を待ちます。
  - `act` の外で render した後は、操作対象の要素が存在するまで待つか、`apps/web/app/test/browser-layout.ts` を使ってから操作します。
- **復元しない事項**: 機械検査へ置き換わったトークン値や DOM 断片の一覧は復元しません。

## effect・タイマー・コメント・モック

- **機械検査で強制済み**: `pnpm lint` が実行する `scripts/agent-pattern-ratchet.mjs` は、`origin/main` との merge-base（CI では PR とマージキューの base）と比べて、変更したファイル全体で次の数が増えたら失敗します。比較は rename を追跡するので、ファイルを移動しただけでは数は変わりません。テストを除く製品コードの `useEffect`・`useLayoutEffect`・`useInsertionEffect`、`setTimeout`・`setInterval`・`setImmediate`・`requestAnimationFrame`・`requestIdleCallback`・`queueMicrotask` への参照（呼び出しに限らず、引数として渡す、メンバーとして読む、分割代入で取り出す、`react` とタイマーモジュールから別名で import する場合を含む。型の位置と `typeof` は除く）、製品コードと `scripts/` のコメント行。テンプレートリテラルでは、`<script>` 要素の中の `//` と `/* */` をすべて数え、それ以外では行頭の `//` だけを数えます（`//cdn.example.com` のようなプロトコル相対 URL は除く）。行で数えるので、既存のコメントに行を足しても失敗します。`.js` の JSDoc 型は数えません。次のどれかで始まる 3 行以内のコメントも数えません。理由つきのツール指示（`oxlint-disable-next-line <rule> -- <理由>`、`react-doctor-disable-next-line <rule> -- <理由>`、`@ts-expect-error <理由>`）、`/// <reference>`、`@vite-ignore`、スクリプト内の一覧にあるベンダーの `quirk(<vendor>):`、`compat:`、git が追跡するテストファイルを名指しする `invariant: … (test: <path>)`。行単位の例外は 3 行以内の `agent-allow(<rule>): <理由>` で、出力に一覧されます。
- **機械検査で強制済み（モック）**: 同じスクリプトは、`apps/web` のテストがアプリのモジュール（`~/` または相対パス）を対象に呼ぶ `vi.mock`・`vi.doMock` の数も数えます。この数だけは変更したファイル全体の合計ではなくファイル単位で比べ、1 つでも merge-base より増えたら失敗します。base にないファイルは 0 から数えるので、あるテストファイルからモックを減らしても、別のテストファイルや新しいテストファイルでモックを増やす分には使えません。結果として `apps/web` のテスト全体の合計は増えません。`cloudflare:workers`・ベンダー SDK・`fetch` のような外部境界のモックは数えません。
- **人が判断する現行規則**: `agent-allow` は、エラー文が示す直し方（レンダー中の計算、イベントハンドラ、`apps/web/app/hooks` の名前付き hook、観測できる条件での待機、`AbortSignal.timeout`、名前・型・テスト・PR 本文）がどれも当てはまらないときだけ使います。
- **復元しない事項**: なし。

## Tests

ブラウザ待機、機能判定、lint の適用範囲は [Browser test waits](../../apps/web/app/test/browser-test-waits.md) を参照してください。

- **機械検査で強制済み**: Public CI の `changed-browser-repetitions` ジョブ（チェック名 `Changed browser behavior repetitions`）と `Flaky detector` ワークフロー（`.github/workflows/flaky-detector.yml`）が、反復実行によって不安定なテストを検出します。
- **機械検査で強制済み**: `scripts/test-reliability-lint-plugin.mjs` は、テストで query した要素の `click()`・`focus()`・`dispatchEvent()` を optional chaining で呼ぶことと、観測できる条件を待たない `setTimeout` の待機を拒否します。経過時間そのものを確かめる待機だけは `test-wait: elapsed-time — 理由` を付けて許可します。
- **機械検査で強制済み**: PR、マージキュー、ローカルの `pnpm test:behavior-browser` は Chromium と WebKit だけでブラウザテストを回します。Firefox は毎晩の `Flaky detector` だけで回します（`scripts/public-ci-contract.test.mjs`）。Firefox で確かめたいときは `pnpm test:behavior-browser --project=firefox` を使います。
- **人が判断する現行規則**:
  - sheet や dialog の開閉後にフォーカスや開閉状態を検証するときは、マウント・アンマウントとアニメーション完了を待ちます。`[data-slot="sheet-content"]` の出現・消失など観測可能な条件で待ちます。
  - `vi.waitFor` で重い処理（大きな文書、多数のコメント、マイグレーションを再適用する D1 リセット）や既定の 1 秒を超え得る条件を待つ場合は、CI ランナーがローカルの約 2 倍かかることを見込んで明示的な timeout を指定します（短時間で終わる条件は既定値のままで構いません）。重いフィクスチャを使うテストにも同様に明示的な timeout を設定します。D1 スイートのテストとフックの timeout は `apps/web/app/test/vitest.d1.config.ts` を参照します。
  - サブピクセルのレイアウト値は、根拠を明記した許容誤差で比較します。一時ディレクトリはテストごとに固有のものを使います。
  - ブラウザテストでは、まず iframe 自体にフォーカスを当ててから内部要素へフォーカスを移します（Firefox ではフレームの browsing context にフォーカスがないと、内部要素で `focus()` を呼んでも `<body>` にフォーカスが残ることがあるためです）。
- **復元しない事項**: 現行実装に該当がないテスト手順は復元しません。

## Workers

- **機械検査で強制済み**: リクエストのエントリポイントの契約は `apps/web/workers/app.test.ts`、画面のコードをリクエストの前に読み終えることは `apps/web/app/test/check-production-route-build.mjs`、認証がリクエストを待たずに初期化を終えることは `apps/web/app/d1-tests/better-auth-schema.test.ts`、ビルドした Worker が最初の認証リクエストに答えることは `apps/web/integration/auth-startup.test.ts`、live websocket の入場判定は `apps/web/workers/app-live-admission.test.ts`、cron の振り分けと各 job は `apps/web/workers/scheduled-jobs.test.ts` が検査します。いずれも `cloudflare:workers` の `env.DB` にインメモリ SQLite の D1 binding を差し、アプリ側のモジュールは実物を動かします。
- **人が判断する現行規則**: リクエスト内で作った Promise を、isolate の生存期間にわたるキャッシュへ保存しません。認証のインスタンスは `apps/web/app/services/auth/auth.server.ts` のモジュールスコープで 1 度だけ作り、リクエストの中では作り直しません。`apps/web/workers/app.ts` は React Router の server build を静的に import し、リクエストの中で読み込みません。リクエストの中で読み込むと、そのコンパイル時間が最初のリクエストの CPU 時間に加わります。途中で中断されたリクエストの Promise を isolate 全体で使い回すと、未解決状態が後続のリクエストへ引き継がれてしまうためです。
- **機械検査で強制済み**: 認証の読み取りが遅いだけなら記録して待ちます。D1 の失敗や無応答でセッションを読めないときは 503 を返し、未サインインとして扱いません。`apps/web/app/services/auth/auth.server.slow-calls.test.ts` と `apps/web/app/services/auth/auth.server.session-errors.test.ts` が検査します。
- **復元しない事項**: 公開範囲外の運用設定は復元しません。

## i18n

- **機械検査で強制済み**: 翻訳の呼び出し箇所で指定するキーは、`apps/web/app/i18n/messages.ts` が型検査します。`apps/web/app/i18n/catalog-parity.test.ts` は、en.json と ja.json でキーがそろっていること、キーごとのプレースホルダーがそろっていること、en に文があるキーには ja にも文があることを検査します。`tPlural` が連結して作る `One` と `Other` のキーも、同じ検査の対象です。同じテストが、どちらのカタログの値にも literal backtick が入っていないことを検査します。トーストとエラーだけでなく全キーが対象です。
- **人が判断する現行規則**: `apps/web/app/i18n/en.json` と `apps/web/app/i18n/ja.json` で意味をそろえます。日本語 UI に内部用語や英語動詞をそのまま出しません。同じ画面内では文体を統一します。
- **復元しない事項**: 現行実装に該当がない locale 運用規則は復元しません。

## プラン

- **機械検査で強制済み**: `scripts/plan-tier-lint-plugin.mjs` は、課金・料金表示以外のアプリコードで plan を有料プランの名前（`plus`・`team`）と比べることを、TS・SQL・Kysely の `where` のいずれでも拒否します。機能の判定は `apps/web/app/lib/plan-tier.ts` の `planTier`・`isPaidPlan` と、SQL では `apps/web/app/lib/plan-tier-sql.server.ts` の `planInTierSql` を使います。`free` との比較は、新しい有料プランでもそのまま正しいので許可します。
- **人が判断する現行規則**: プランを足すときは、`PLAN_TIERS` に 1 行足して、どの tier（`free`・`individual`・`team`）の機能を持つかを決めます。tier の意味を変えるときは、`planTier` と `planInTierSql` の呼び出し元をすべて確かめます。
- **復元しない事項**: なし。

## Legal

- **機械検査で強制済み**: 法務 Markdown の公開範囲は、`apps/web/app/services/legal-content.server.ts` のテストとビルドが検査します。
- **人が判断する現行規則**: `apps/web/app/legal/` の日英文書は必ず対で確認します。利用者向けの価格表示を変えるときは、法務文書と `apps/web/app/i18n/en.json`・`apps/web/app/i18n/ja.json` の `billing.*` 表示を同じ変更でそろえます。
- **復元しない事項**: 公開範囲外の契約情報は復元しません。

## Updates

- **機械検査で強制済み**: ファイル名、frontmatter、language pair、公開設定の契約は、`apps/web/app/services/updates/updates-content.server.test.ts` と `apps/web/app/services/updates/updates-visibility.server.test.ts` が検査します。
- **人が判断する現行規則**: 本文には、一般化した利用場面、解消する課題、利用者に起きる変化を書きます。外部へ出せない内部文脈は書かず、形式の詳細はパーサーとテストに任せてここへ重複記載しません。
- **復元しない事項**: 機械検査へ置き換わった frontmatter 全項目の一覧は復元しません。

## 会議アプリ

- **機械検査で強制済み**: `apps/meeting-recorder` の Rust、Windows、Mac の検査は `.github/workflows/meeting-recorder.yml` が、会議アプリか `packages/ui` を変える PR と main でだけ実行します。マージキューは待たないので、PR でこの検査が通ってからマージします。
- **機械検査で強制済み（リリース）**: main でこの検査が通ると、`.github/workflows/release-meeting-recorder.yml` が Windows 版に署名して公開し、Mac 版には署名と Apple の公証をして、GitHub の Mac で試します。文字起こしのコードが公開中の Mac 版と同じなら、そのまま公開します。違うときは、GPU での文字起こしを実機で確かめた人が、同じ workflow を手で動かして公開します。署名の鍵を使うのは、この workflow の `production` のジョブだけです。
- **人が判断する現行規則**: インストール済みのアプリは `apps/meeting-recorder/app/src-tauri/tauri.conf.json` の `updater` にある公開鍵と URL で更新を受け取ります。どちらかを変えると、変える前の版に更新が届かなくなるので、変えません。

## アプリ向けの API

- **機械検査で強制済み**: `/api/v1` の操作は `packages/contract/src/v1/index.ts` に 1 回だけ定義します。権限の確認、入力の検証、エラーの応答、仕様書は、この定義から作ります。仕様書 `apps/web/app/lib/openapi-v1.generated.json` が定義と一致することは `pnpm check:contract-surfaces` が検査します。
- **機械検査で強制済み（互換性）**: インストール済みのアプリはサーバーと同時に更新できません。`scripts/check-api-v1-breaking.mjs` は、PR の base の仕様書と比べて、既存の呼び出しが動かなくなる変更を拒否します。形を変えたいときは、別の操作を足します。
- **人が判断する現行規則**: 回数の制限は `apps/web/app/services/rate-limit.server.ts` の `takeRateLimit` を通します。Cloudflare のカウンターは拠点ごとで厳密ではないので、課金や契約上の上限には使いません。

## CLI

- **機械検査で強制済み（リリース）**: main へのマージで `packages/cli/package.json` の版が npm にまだなければ、`.github/workflows/release-cli.yml` が公開します。タグは使いません。npm の tarball に入る CLI の変更は、`scripts/check-cli-version-bump.mjs` が PR の base より版を上げることを求めます。変更履歴に足すのは、上げた版の節です。
- **機械検査で強制済み**: バージョンと changelog は `scripts/check-cli-changelog.mjs`、コマンドと API の公開仕様は `packages/contract/generate-surfaces.mjs` が `packages/contract` の共有契約から生成・検査します。生成済みの capability matrix は `apps/web/app/lib/cli-capability-matrix.json` に置きます。
- **機械検査で強制済み（呼び出し方）**: 利用者や AI に見せる CLI の呼び出しは `npx --yes @artifactshare/cli <command>` にそろえます。グローバルインストールを前提にした `artifactshare <command>` は、インストールしていない環境では動かないためです。`pnpm lint` が実行する `scripts/check-cli-invocation.mjs` は、`apps/web/app`・`docs`・`packages/cli`（README、同梱スキル、`src`）・`packages/contract` のうちテストと生成物を除くファイルで、CLI のコマンド名が続く素の `artifactshare` を拒否します。コードで組み立てるときは `@artifactshare/contract` の `CLI_INVOCATION` を使います。
- **人が判断する現行規則**: コマンド、オプション、JSON 出力、認証の契約を変えるときは、capability matrix・help・リファレンス・同梱スキルを同じ変更でそろえます。トークン保存先を通るテストは OS の credential store から隔離します。引数処理を変えるときは、`packages/cli/src/args.ts` における Gunshi の正規化と空値の扱いを確認します。
- **人が判断する現行規則（互換コード）**: 旧い CLI・旧い設定ファイル・旧いサーバーとの互換のために残すコードは、入れてから 6 か月で削除します。入れるときは、この一覧に削除予定日を足します。セルフホストのサーバーは、使う CLI と同じ時期のものに更新する前提です。
  - 設定キー `default_artifact_visibility`（`home_audience` の旧名、0.7.0 で改名）: 2027-01-13 に削除。
  - `.cursor/rules/artifactshare.mdc` から `.cursor/skills/artifactshare/` への移行（0.20.0）: 2027-04-28 に削除。
  - コマンド `skills`（`ai-tools` の旧名、0.29.0 で改名。`packages/cli/src/args.ts` の `COMMAND_ALIASES`）: 2027-06-12 に削除。
  - `/api/artifacts` の 410 応答は、旧い CLI に移行先を伝えるために期限なしで残します。
- **復元しない事項**: 公開範囲外のリリース操作は復元しません。
