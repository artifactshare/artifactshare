# Post files

You can post HTML, Markdown, PDF, MP4 video, and static sites to Artifact Share. You get a share link as soon as you post, and people open it in a browser.

## What you can do

There are three ways to post. All of them give you the same kind of share link.

- **Browser**: paste Markdown, or choose a file on your computer, and upload it.
- **AI**: tell Claude, ChatGPT, or another AI to "share this on Artifact Share".
- **CLI**: post with a command from a terminal or an automated job.

### What you can post

| Type        | How it appears                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| HTML        | Exactly as you made it. Charts, tabs, and filters work                                                    |
| Markdown    | As a readable article, with a table of contents, tables, code, collapsible sections, and Mermaid diagrams |
| PDF         | With a page list for moving around and text search                                                        |
| MP4 video   | Plays on the shared page                                                                                  |
| Static site | A folder of HTML and images appears as one site                                                           |

You can embed YouTube videos in HTML, Markdown, and static sites.

### Size limits and folder rules

- One post can hold up to 25 MB in total
- A folder can hold up to 50 files, each up to 10 MB
- A folder needs an `index.html` or `index.md` at its top level

## When to use it

- Hand your team the research an AI put together
- Write a company manual in Markdown and keep it at one link
- Show a screen recording or a PDF without asking people to download it
- Let people try an exported design or a prototype screen

## How to do it

### Post from the browser

1. Sign in with a Google or Microsoft account.
2. On Home, select **Add a file**.
3. Paste your Markdown and pictures, or drop a file. You can also select **File** or **Folder**.
4. Choose who can view it with the button to the left of **Upload**.
5. Select **Upload**.

![The upload dialog. Formatting buttons sit above a large field that shows headings and lists as they will look. Below it is a row with File, Folder, the audience, and Upload.](/guides/images/upload.en.webp)

Text you copy from an AI answer, Google Docs, or a similar page keeps its headings, lists, tables, and links, because it is turned into Markdown as you paste. The field shows headings, tables, and lists close to how they will look. Type **/** or select **+** to add a heading, list, table, picture, and more.

What you write becomes a new Markdown file, titled by its first heading. To update it later, use an AI or the CLI.

You can paste or drop PNG, JPEG, GIF, or WebP pictures while you write, up to 10 MB each and 50 in total. They are saved with the text. Write a description right below each picture.

The shared page opens when the upload finishes. Select **Copy link** and send the link.

### Post from an AI

[Connect your AI](/connect) to Artifact Share, then give it an instruction like this one.

```text
Share this report on Artifact Share. Keep it visible only to me for now.
```

The AI returns a share link that you can open on another device. This also works when you start a draft on your phone and continue on a computer.

### Post from the CLI

```bash
npx --yes @artifactshare/cli share ./report.html --visibility private
```

With `--visibility private`, only you can see the file. Pass a folder path to post a static site.

When you post a Markdown file, the CLI also posts the images in the same folder or below it. Write each image in the text as a relative path. You can use PNG, JPEG, GIF, and WebP, up to 10 MB each, 50 images, and 25 MB in total. This needs CLI 0.38 or later.

### Check a file before you post it

The CLI `preview` command shows the file in your own browser as it will look after you share it. Previewing alone does not send the file anywhere.

```bash
npx --yes @artifactshare/cli preview ./report.html
```

## What you cannot do

- Rewrite a posted file in the browser
- Post a Word, Excel, PowerPoint, CSV, or ZIP file on its own
- Show a PDF that has a password
- Load outside data, such as your own API, from HTML. Include the data in the file instead
- Post after signing in with an email code. That sign-in method is for viewing and commenting
