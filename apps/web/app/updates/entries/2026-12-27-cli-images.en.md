---
title: Share a local Markdown file with its images
date: 2026-12-27
products: [cli]
kind: new
---

From CLI 0.38.0, one `npx --yes @artifactshare/cli share plan.md` also sends the local images the Markdown refers to. Notes with charts or screenshots your AI made become a single link.

<!-- more -->

Keep the images in the Markdown file's folder or below it, and refer to them by a relative path such as `images/chart.png`. You can send up to 50 PNG, JPEG, GIF, or WebP images, 10 MB each and 25 MB together with the Markdown. The CLI names any image it could not find or send, with the reason.

When `update` changes only the text, images it still refers to by the same path stay. `preview` shows local images, and `download` saves the Markdown and its images together.
