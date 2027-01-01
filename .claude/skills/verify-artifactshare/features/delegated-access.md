# Delegated access

A person can let a program act for them: a personal API token, a CLI sign-in, an agent key for one project, a publisher app, an MCP connection, or a workspace bot. Each kind reaches only the files and actions that `apps/web/app/lib/delegated-access.json` lists. An installed app is the exception: `packages/contract/src/v1/index.ts` lists its operations, and it reaches only the Markdown and HTML files it made.

## Sub-features

- Approve each kind of credential on its own screen.
- Refuse every operation and target outside the credential's row, and leave the file unchanged.
- Allow every operation and target inside it.
- Let a publisher app share its own files with the projects the person allows, and take them back.

## How to get to it (user POV)

- API token: Settings › Apps and connections › Create token.
- CLI sign-in, agent key, and publisher app: the program opens `/device?user_code=<code>`. The person answers `Did you start this sign-in yourself?`, then reviews what the program can do and allows it. `Settings > Apps and connections` lists all three under `Devices signed in with the CLI`, each with `Sign out`, and offers `Sign out all` with two or more.
- MCP connection: the AI service opens the `Allow MCP connection` page, where the person picks `Read and write` or `Read only`. `Settings > Apps and connections` switches or disconnects it later, and offers `Disconnect all` with two or more connections.
- Installed app (Artifact Share Meetings): the app opens `/api/auth/oauth2/authorize` with `client_id=artifactshare-meetings`. The `Sign in to Artifact Share Meetings` page shows the account and what the app can do. `Settings > Apps and connections` lists each computer under `Signed-in apps`, only while one is signed in, with `Sign out` per computer and `Sign out all` for two or more. Signing out one of several computers stops its refresh at once, and its current 15-minute token works until it expires; the dialog says `within 15 minutes`.
- Bot: a workspace admin opens Settings › Bots › `Create a bot`.

## Driving it with Playwright and the CLI

- `scripts/journeys/delegated-access.mjs` approves every credential except an installed app in the browser, then calls the REST API and the MCP endpoint with each one. The credential is the subject here, so direct calls are the proof, unlike in the other features.
- Every difference from the table is one line, such as `publisher read own-private: the table says refused, the app answered 200`.
- A program can add `&account=<user id>` to the `/device` address. The page then offers approval only to that account, and shows any other how to switch or copy the link.
- A publisher app reads `GET /api/cli/destinations` and sends the person to its `choose_url`, `/destinations/<client id>`, to allow or remove a project. `Settings > Apps and connections` links to the same page from the app's row.
- After a deliberate change to what a credential may do, change the table in the same commit.
- **Installed app.** No journey drives it. Open `/api/auth/oauth2/authorize` with `client_id=artifactshare-meetings`, `redirect_uri=http://127.0.0.1:9/callback`, `response_type=code`, `scope=offline_access files:app meetings:write`, a `state` and an S256 PKCE challenge. Click `Sign in`, read the `code` from the request to the redirect address, and exchange it at `/api/auth/oauth2/token` with `device_name`. With the token, `GET /api/v1/connection` answers 200, `POST /api/v1/artifacts` with an `Idempotency-Key` header makes a file only the person can open, and `GET /api/v1/projects` returns the `choose_url`.
- **End everything at once.** No journey drives it. `Sign out all` › `Sign out all` under `Devices signed in with the CLI` makes the next call with a publisher's token answer 401. `Disconnect all` › `Disconnect all` empties the list of connections.

## Gotchas

- The Team workspace keeps link sharing off. The journey counts `link-sharing-disabled` as admitted, because that refusal is the workspace's rule and not the credential's.
- Files that the workspace can see outside any project need a company sign-in domain, which the dev personas lack, so the table has no such target.
- Slack posts and reads through its own signed webhook and holds no such credential. It is not configured locally and is unverified here.
