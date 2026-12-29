# 会議アプリのアイコン

coral のタイルに白い吹き出しを置き、その中に本体のマーク `as` を入れる。`as` の字形と色は [`docs/brand/icon.svg`](../../../../../docs/brand/icon.svg) と同じ。

- **`icon.svg`** — 40px 以上の原本。
- **`icon-small.svg`** — 32px 以下の原本。吹き出しと `as` を大きくして、本体の coral のタイルと見分けられるようにしている。
- **`build.sh`** — 原本から `32x32.png`、`128x128.png`、`icon.ico`、`icon.icns` を書き出す（`rsvg-convert` と `python3` が必要）。原本を変えたら実行する。

macOS 用の `icon.icns` だけは、1024 のうち 824 をタイルにして周りに余白を取る。Windows 用は余白を取らない。
