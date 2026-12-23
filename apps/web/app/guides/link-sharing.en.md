# Link sharing details

When you share a file with **Anyone with the link**, people who have the link can open it without signing in. This page covers expiration, differences between plans, publishing limits, and what happens when a link is paused. For the steps, see [Choose who can view](/guides/who-can-view).

## What the link looks like

Each file shared by link has its own address.

- The link you send: `https://<id>.artifactshare.link/`
- The page where the owner manages it: `https://artifactshare.com/a/<id>`

Select **Open as a recipient** to check what people who are not signed in will see before you send the link.

On that page, the ⓘ next to the author's name lets people report the file. If a new account shared the page, a screen may ask people to confirm before they follow a link to another site.

## Expiration

Each file has an end date or **No expiration**. Workspace settings decide the choices.

| Setting            | Meaning                          | Value in a new workspace | Allowed values                  |
| ------------------ | -------------------------------- | ------------------------ | ------------------------------- |
| Default expiration | Filled in when you create a link | 30 days                  | 1 to 365 days, or no expiration |
| Maximum expiration | The longest you can choose       | No limit                 | 1 to 365 days, or no limit      |

- The owner and admins change these in **Settings** under **External sharing**.
- The default can be no expiration only when the maximum is no limit.
- If you shorten the maximum, existing links that last longer are shortened too, including links with no expiration.
- Changing your plan does not change saved settings.

After a link expires, people who only have the link cannot open the file. People who can view it another way still can, such as the owner, specific people, and project members. Set a new end date to share it by link again.

## Differences between plans

|                                         | Free | Plus | Team |
| --------------------------------------- | ---- | ---- | ---- |
| Link sharing for each file              | Yes  | Yes  | Yes  |
| Default and maximum expiration          | Yes  | Yes  | Yes  |
| Turn off and on for the whole workspace | -    | -    | Yes  |
| Publishing limit in new workspaces      | Yes  | -    | -    |

Link sharing starts turned off in a new Team workspace. The owner or an admin turns it on under **External sharing**.

Turning it off for the workspace also stops existing links. Turning it on again does not bring back links that have expired.

## The limit in new Free workspaces

A Free workspace that is less than 14 days old can share up to 20 files by link in 24 hours.

- Each file counts once. Updating a file that is already shared by link does not add to the count.
- If you stop sharing or delete a file, the slot stays used until 24 hours have passed.
- Links you already shared, and sharing with specific people, keep working at the limit.

## Pauses and reviews

We may pause link sharing for a file after a report or an automated review. A person decides. An automated review alone never pauses a link.

When we pause a file, we email the owner with the reason. People who only have the link cannot open it, but the owner and specific people can. If you think the file is fine, open its audience settings, select **Ask for a review**, and explain why. We also send an email when sharing resumes.

## Expiration in the CLI and MCP

| What you want              | CLI                               | `link_expires_at` in MCP      |
| -------------------------- | --------------------------------- | ----------------------------- |
| Set an end date            | `--link-expires-at <RFC3339 UTC>` | A UTC time in RFC 3339 format |
| No expiration              | `--no-link-expiry`                | `null`                        |
| Leave it out when creating | Default expiration                | Default expiration            |
| Leave it out when editing  | Keeps the current value           | Keeps the current value       |

You cannot use both CLI options together. In the result, `link_expires_at` is the end date, or `null` for no expiration.

At the publishing limit, the CLI returns `link_publish_rate_limited`. MCP and the Web API return `link-publish-rate-limited`. Wait for the time given in the response, then try again.
