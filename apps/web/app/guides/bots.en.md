# Bots and project roles

What anyone can do in a project comes from their role, and bots work the same way. This guide walks through how a workspace, its projects, its people, its bots, their roles, and a bot's owner fit together.

## How the pieces fit together

![A workspace holds people, bots, and projects. People and bots each hold a role per project, and every bot has one owner.](/guides/bots/relationships.en.svg)

- **Workspace**: your company or team. Every member and every project lives inside one.
- **Project**: where files are kept.
- **Member**: a person or a bot. A bot is a member that is not a person.
- **Role**: decided per project. **View only**, **Can post**, and **Can manage**, each wider than the one before it.
- **Owner**: one person per bot, responsible for that bot.

Roles are per project. Holding Can manage in one project says nothing about the next one, where you may hold no role at all.

## What each role can do

|                                          | View only | Can post | Can manage |
| ---------------------------------------- | :-------: | :------: | :--------: |
| See the project and its files            |     ✓     |    ✓     |     ✓      |
| Post a file                              |           |    ✓     |     ✓      |
| Update a file somebody else posted       |           |    ✓     |     ✓      |
| Change the project's settings            |           |          |     ✓      |
| Add and remove members (people and bots) |           |          |     ✓      |
| Delete somebody else's file              |           |          |     ✓      |
| Approve an access request                |           |          |     ✓      |
| Archive and delete the project           |           |          |     ✓      |

## How your role is decided

Read down the list. The first line that applies is your role in that project.

1. If your workspace access has stopped (a removed member, a stopped bot), you hold no role.
2. If **you created the project**, you hold Can manage.
3. If you are a **workspace admin**, you hold Can manage in every project in the workspace.
4. Otherwise you hold whichever is wider: the **role in the project's member list**, or the **workspace default role** on a project open to everyone in the workspace.

On a project whose audience is everyone in the workspace, every workspace member gets the default role. That default is the **People at your company can only view** setting beside the project's audience. Ticked, the default is View only; unticked, it is Can post.

Somebody in another workspace, an external project member, holds View only once they are in the member list. Giving them Can post or Can manage there still leaves them at View only.

## A bot is a member that is not a person

A bot posts and reads files in place of a person. It joins a project's member list like anyone else and follows the same roles. Three things set it apart.

- **It works only where it holds a role.** In a project whose member list it is not on, it can neither read nor post.
- **It never holds Can manage.** A bot can be set to View only or Can post, and nothing else.
- **It never takes the workspace default role.** A project open to everyone in the workspace does not let a bot in on its own.

Whether a bot can post follows from its role in that project alone. There is no separate list of places it may post to.

Publishing a skill counts as posting. A bot publishes a skill only into a project where it holds Can post (`skill publish --project`), and adds new versions (`--to`) only to the skills there that it owns or is a maintainer of. A skill a bot publishes is owned by the bot.

So to let a bot that already works in one project read another, **a person with Can manage in that other project adds the bot to its member list**. Nothing changes on the bot itself.

## Add a bot to a project

In the project's **Project members**, type the bot's name the way you would add a person. The suggestion carries a `bot` badge. Its address is never shown, so there is nothing to look up or type.

![The project members dialog. Typing part of a name brings up a suggestion carrying a bot badge.](/guides/bots/project-members-bot.en.webp)

Choose View only or Can post. Adding and removing is for people with Can manage in that project.

## Create a bot

There are two places to create one, and the bot that comes out is the same either way.

**Settings > Bots** is open to workspace admins. It lists every bot in the workspace with its owner, the projects it is in, and when it was last used.

![The Bots list in Settings. Each bot shows the projects it is in with its role there, its owner, and when it was last used.](/guides/bots/settings-bots.en.webp)

**A project's Project members** is open to people with Can manage there. Create a bot from it with the **Create a bot** link under the add field.

Either way the bot joins one project as it is created. From Settings > Bots you pick that project; from a project's Project members it joins that project, and you pick View only or Can post. **Whoever creates the bot becomes its owner.**

The token is shown once, right after the bot is created. It cannot be shown again, so feed it into the automation that will use it there and then. If you miss it, reissue the token later.

When this workspace cannot use bots, no way to create one is offered.

## What the owner and workspace admins can do

A bot's owner and the workspace admins can each:

- **Reissue its token.** The previous token stops working at once, even if it was never used. The bot keeps its name and its authority over the files it posted.
- **Stop the bot.** Every role it held is removed and its credential is revoked. The files and comments it posted stay.
- **Hand it over to somebody else.**

All three are in **Settings > Bots** and in the "…" menu on the bot's row in a project's member list.

![The project members dialog. People and bots sit in one list, and a bot row's "…" menu offers Reissue token, Change owner, and Stop bot.](/guides/bots/members-bot-menu.en.webp)

Changing the owner means picking another member who is still in the workspace.

![The Change owner confirmation. The new owner is picked from the candidates.](/guides/bots/change-owner.en.webp)

Open that menu without being the owner and it names the owner instead of offering the actions. Managing the project is not enough to drive somebody else's bot, so ask that owner or a workspace admin to reissue the token, stop the bot, or hand it over. For a bot with no owner, the menu points you at a workspace admin.

Somebody with Can manage in a project can remove a bot from that project, either by clearing its row in the member list and saving or with **Remove from project** in Settings > Bots. Only its role there goes; the bot keeps working in its other projects, and the files it posted stay.

## When the owner leaves, and when nobody uses the bot

When a bot's owner leaves the workspace, the workspace admins are told. Unless somebody takes the bot over within 30 days, it stops on its own. To take it over, change the owner from **Settings > Bots** or from the "…" menu on the bot's row in the project's member list.

A bot nobody has used for 90 days also gets the workspace admins told. If it is still unused 30 days after that notice, it stops on its own. One use after the notice is enough to keep it running.

A bot whose projects have all been archived stops on its own too.

## A personal agent is a different thing

An agent, your own CLI credential narrowed to a single project, is not a bot. An agent acts as you, so it uses your roles. It is not a member of its own, and it has no owner.

Reach for a bot when the work should run under a name of its own, or when the same credential should keep working as the person behind it changes.

## Related guides

- [Guide for workspace admins](/guides/workspace-admin)
- [CLI reference](/guides/cli)
