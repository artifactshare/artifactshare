---
title: 手元の Markdown を、画像ごと共有できるようになりました
date: 2026-12-27
products: [cli]
kind: new
---

CLI 0.38.0 から、`npx --yes @artifactshare/cli share plan.md` の一回で、Markdown が参照している手元の画像も一緒に送れます。AI が作ったグラフやスクリーンショット入りのメモも、そのまま一つのリンクになります。

<!-- more -->

画像は Markdown と同じフォルダか、その下に置き、`images/chart.png` のような相対パスで参照してください。PNG、JPEG、GIF、WebP を 50 枚まで、1 枚 10 MB、Markdown と合わせて 25 MB まで送れます。見つからない画像や送れない画像は、パスと理由を知らせます。

`update` で本文だけを直したときも、同じパスで参照している画像は残ります。`preview` は手元の画像を表示し、`download` は Markdown と画像をまとめて保存します。
