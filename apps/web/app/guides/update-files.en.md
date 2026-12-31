# Update files and keep history

In Artifact Share, you update a posted file at the same URL. Anyone who opens a link you already sent sees the latest content. Earlier content stays in the version history.

## What you can do

- Add a new version at the same URL
- Open earlier versions of HTML, Markdown, and static sites
- See who added each version, and when
- Add text to the end of a Markdown or HTML file, from an AI or the CLI
- Decide how many versions to keep for each file

If a file has changed since you last opened it, the shared page tells you.

## When to use it

- A rule changed, so you fix the manual without sending a new link
- You apply review comments to a spec
- You add today's part to the meeting notes
- You keep a daily report at one link

## How to do it

### Update from the browser

1. Open the file and select the version number at the bottom right.
2. Drop the fixed file into the **Add new version** box, or select **Choose file**.

![The version history. Versions v3, v2, and v1 are listed newest first, with a box for adding a new version below.](/guides/images/history.en.webp)

### Open an earlier version

1. Select the version number at the bottom right.
2. Select the version you want from the history.
3. When you finish, select **Back to current version**.

The owner can open every version. Other people can open the version that was current when the file was shared with them, and anything newer. Older draft content does not become visible to people you share with later.

To go back to earlier content, add that content again as a new version.

### Update from an AI or the CLI

Give your AI the link and an instruction.

```text
Update https://artifactshare.com/a/abc123 with the fixed content.
```

With the CLI, use this command.

```bash
npx --yes @artifactshare/cli update https://artifactshare.com/a/abc123 ./report.html
```

To update on a schedule, run this command from an outside system such as GitHub Actions. Use a [bot](/guides/bots) to run it without a person's account.

### Decide how many versions to keep

Every version is kept at first. For a file you update often, select **Open history and version settings** and set how many of the latest versions to keep. Only the file's owner can change this setting.

Once you set a number, older versions are deleted. **Deleted versions cannot be restored.**

## Who can update a file

- The owner of the file
- For a file in a project, people with **Can post** or **Can manage** in that project
- For a file outside a project, people in the same workspace, if the file is shared with everyone in the workspace

The rules are the same from the browser, an AI, or the CLI.

The owner and the share link stay the same when someone else updates the file.

## What you cannot do

- Edit the body in the browser, or edit together at the same time
- Compare two versions with the differences highlighted
- Open earlier versions of a PDF or a video on the shared page
- Announce an update by email or in Slack
