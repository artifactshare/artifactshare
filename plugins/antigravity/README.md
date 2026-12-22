# Artifact Share for Antigravity

Share what Antigravity builds as one link. Your team opens it in a browser and leaves comments, and Antigravity reads them and updates the same link.

## What you can do

- Share an HTML or Markdown report without leaving the conversation.
- Share a folder, static site, PDF, or MP4 video with the Artifact Share CLI.
- Ask Antigravity to read the comments, make the changes, and reply.
- Choose who can open a document: only you, people you name, a project, your workspace, or anyone with the link.

## Set up

1. Install the plugin. It needs a free [Artifact Share](https://artifactshare.com) account, which you can create with Google when you sign in.
2. Open Artifact Share under **Plugins > Installed**, or run `/plugin` in Antigravity CLI. Start sign-in there and sign in with Google in the browser.
3. Copy the authorization code from the browser and paste it into Antigravity.

To check the connection, ask “List my Artifact Share projects”.

## What the plugin adds

| Component              | What it does                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `artifact-share` skill | Tells Antigravity which route to use, what to check before sharing, and when to ask            |
| MCP server             | Connects to `https://artifactshare.com/mcp` to share, read, comment on, and organize documents |

There are no hooks, background processes, or bundled programs. Content goes to Artifact Share only when Antigravity calls one of its tools or runs its CLI, and Antigravity's permission settings apply to both.

Folders, PDFs, and videos need the [Artifact Share CLI](https://artifactshare.com/guides/cli), which runs through `npx` and needs Node.js 22.19 or newer. Antigravity asks you before the first run. The CLI signs in separately. When it runs, it also updates copies of its own skill that you installed earlier.

If your workspace keeps writing guidelines on Artifact Share, Antigravity can read them before it writes a document. Your own request, rules, and skills come first.

## Help

- [Connect guide](https://artifactshare.com/connect#antigravity)
- support@artifactshare.com
- [Terms](https://artifactshare.com/terms) and [privacy policy](https://artifactshare.com/privacy)
