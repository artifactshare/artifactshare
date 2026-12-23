# Search details

Search in Artifact Share looks through the titles, descriptions, and body text of files you can view. This page covers what is searched, filters, and the daily limit.

## What is searched

| Type              | Title and description | Body text                    |
| ----------------- | --------------------- | ---------------------------- |
| HTML and Markdown | Yes                   | Yes                          |
| Static sites      | Yes                   | The HTML and Markdown inside |
| PDF and MP4 video | Yes                   | No                           |

Only the current version of the body text is searched.

### Files that appear

- Your own files
- Files shared with you as a specific person
- Files in projects you can view, and files shared with everyone in the workspace
- Files shared by link that you opened while signed in. They appear only while the link works

Files that you can open only because you are an owner or admin do not appear. Select **Include archived projects** to include files in archived projects.

## How to search

Press `⌘K`, or `Ctrl+K` on Windows. You can also press `/` when you are not typing in a field.

Suggestions appear as you type. Press Enter without choosing one to open the results page. Suggestions cover less than the results page, so a file that is not suggested may still be in the results.

| Suggestion            | What happens               |
| --------------------- | -------------------------- |
| An owner or a project | It is added as a filter    |
| A file                | The file opens             |
| An earlier search     | The same search runs again |

## Filters

- **Owner**: choose a name.
- **Project**: choose a name, or **No project**.
- **Period**: choose the past 7, 30, or 90 days, or a range of dates. It uses **Updated** or **Last viewed by me**.

Results show up to 1,000 files. Add filters if there are too many.

## The daily limit

Each person can search 1,000 times a day on every plan. The day changes at midnight UTC.

Searches on the web, in the CLI, through MCP, and through the API are counted together. Showing suggestions, searching with filters only, and loading the next page each count as one. Looking at your history with an empty field does not count.

At the limit, you see the time when you can search again.

## Search from an AI or the CLI

Use `list_artifacts` in MCP, or this command in the CLI.

```bash
npx --yes @artifactshare/cli artifacts list --q "deadline" --json
```

A bot, or an AI with limited access, searches only the projects it can read. The [CLI reference](/guides/cli#recovery) explains how to handle errors.
