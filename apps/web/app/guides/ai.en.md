# What AI can do

You can connect Artifact Share to the AI you already use. Your instructions are enough to post files, update them, search, and answer comments. Artifact Share does not include an AI that writes for you.

## What you can do

| Example instruction                         | What the AI does                                |
| ------------------------------------------- | ----------------------------------------------- |
| "Share this report"                         | Posts it and returns a share link               |
| "Update this link with the fixed content"   | Updates it at the same URL                      |
| "Find the reschedule spec and summarize it" | Searches and reads the files you can view       |
| "Deal with the open comments"               | Reads the comments, fixes the file, and replies |
| "Put this in the company rules project"     | Moves the file                                  |
| "Show this to everyone in the workspace"    | Changes who can view it                         |

The [AI integrations](/share-with-ai) page has more examples to copy.

## Two ways to connect

|                  | Remote MCP                              | CLI                                         |
| ---------------- | --------------------------------------- | ------------------------------------------- |
| Works with       | AI you use in a chat                    | AI that works with files on your computer   |
| Examples         | Claude, ChatGPT, Gemini for business    | Claude Code, Codex, Antigravity, Grok Build |
| What it can post | One HTML or Markdown file               | Folders, static sites, PDF, and video too   |
| First step       | Add Artifact Share in the AI's settings | Run one command                             |

The steps differ for each AI. Choose yours in [Connect AI tools](/connect).

## When to use it

- Pass research from a chat straight to your team
- Have an AI tidy up your notes and put them in the meeting notes project
- Have an AI read the comments on a spec and fix it at the same URL
- Have an AI search the company rules and answer a question

## What the AI can see

The AI acts as the account of the person who connected it. It cannot see files that person cannot see.

You can limit an AI that uses the CLI to one project.

```bash
npx --yes @artifactshare/cli login --preset agent
```

Choose one project in the browser. The AI can then post in that project, update files such as the ones it made, and comment. It cannot delete files, move them, or change who can view them.

When you connect an app such as Claude or ChatGPT over remote MCP, the approval page asks you to choose “Read and write” or “Read only”. “Read and write” is selected at first. With “Read only”, the AI cannot create, change, share, or delete anything.

To change this later, or to disconnect the app, open “MCP and CLI” in Settings. Both take effect right away.

To run an automated job for a team instead of using a personal account, use a [bot](/guides/bots).

## Make the AI follow company rules

A **skill** is a set of company rules that an AI follows when it makes a document. It can hold rules for look, structure, and wording, plus sample files. Every AI reads the same skill before it makes a document.

Open [Skills](/skills/start) in the left menu to find three official skills, ready to use. Make one your default on its page, and your AI reads it every time before it makes a document. To add a skill with your own company rules, use “Post a skill”.

## What you cannot do

- Have an AI write inside the Artifact Share screen
- Post a folder, PDF, or video through remote MCP
- Run an AI on a schedule. If you need that, run the CLI from an outside system
