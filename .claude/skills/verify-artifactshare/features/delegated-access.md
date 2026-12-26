# Delegated access

A person can let a program act for them: a personal API token, a CLI sign-in, an agent key for one project, a publisher app, an MCP connection, or a workspace bot. Each kind reaches only the files and actions that `apps/web/app/lib/delegated-access.json` lists.

## Sub-features

- Approve each kind of credential on its own screen.
- Refuse every operation and target outside the credential's row, and leave the file unchanged.
- Allow every operation and target inside it.

## How to get to it (user POV)

- API token: Settings › AI tools and CLI › Create token.
- CLI sign-in, agent key, and publisher app: the program opens `/device?user_code=<code>`, and the person approves.
- MCP connection: the AI service opens the `Allow access` page, where the person picks `Read and write` or `Read only`. `Settings > AI tools and CLI` switches or disconnects it later.
- Bot: a workspace admin opens Settings › Bots › Add bot.

## Driving it with Playwright and the CLI

- `scripts/journeys/delegated-access.mjs` approves every credential in the browser, then calls the REST API and the MCP endpoint with each one. The credential is the subject here, so direct calls are the proof, unlike in the other features.
- Every difference from the table is one line, such as `publisher read own-private: the table says refused, the app answered 200`.
- After a deliberate change to what a credential may do, change the table in the same commit.

## Gotchas

- The Team workspace keeps link sharing off. The journey counts `link-sharing-disabled` as admitted, because that refusal is the workspace's rule and not the credential's.
- Files that the workspace can see outside any project need a company sign-in domain, which the dev personas lack, so the table has no such target.
- Slack posts and reads through its own signed webhook and holds no such credential. It is not configured locally and is unverified here.
