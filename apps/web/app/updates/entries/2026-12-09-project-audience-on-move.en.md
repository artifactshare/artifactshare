---
title: Files you put in a project now reach its members
date: 2026-12-09
products: [web, cli, mcp]
kind: improve
---

A file created inside a project now stays shared with the project members when an AI tool names specific people to share it with; those people are added on top. It becomes Specific people only when you ask for that.

<!-- more -->

Moving an Only me or Specific people file into a project that only its members can view now switches it to Project members. People you shared it with individually keep access. The switch happens only when the file's owner or a workspace admin moves it.

When the destination is a project everyone in the company can view, or one with members outside your organization, sharing stays as it is, and the move dialog and the CLI and MCP results tell you how to change it. To move a file without changing who can view it, clear the checkbox in the move dialog, or use `move --keep-visibility` in the CLI.
