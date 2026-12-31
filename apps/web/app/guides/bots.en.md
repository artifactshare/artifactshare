# Bots and project roles

A role decides what someone can do in a project. A bot is a member that posts and reads files in place of a person, and it follows the same roles.

![A workspace holds people, bots, and projects. People and bots each hold a role per project, and every bot has one owner.](/guides/bots/relationships.en.svg)

## The three roles

| Can do                                                                            | View only | Can post | Can manage |
| --------------------------------------------------------------------------------- | :-------: | :------: | :--------: |
| See the project and its files                                                     |     ✓     |    ✓     |     ✓      |
| Post files                                                                        |           |    ✓     |     ✓      |
| Update other people's files                                                       |           |    ✓     |     ✓      |
| Change project settings and members                                               |           |          |     ✓      |
| Switch other people's files between project members and everyone in the workspace |           |          |     ✓      |
| Delete other people's files                                                       |           |          |     ✓      |
| Approve access requests                                                           |           |          |     ✓      |
| Archive or delete the project                                                     |           |          |     ✓      |

## How a role is decided

The first rule that applies, from the top, sets the role.

1. A person removed from the workspace, or a stopped bot, has no role.
2. The person who created the project can manage it.
3. The workspace owner and admins can manage every project.
4. Other members get the role set in the member list. In a project open to everyone in the workspace, they get that role or the project's default role, whichever allows more.

The default role is **Can post**. To make it **View only**, edit the project and select **People at your company can only view**.

People outside your company always have **View only**, even if the member list says something else.

## How a bot differs from a person

- A bot works only in projects it has been added to. It does not join projects that are open to everyone in the workspace.
- A bot can have **View only** or **Can post**. It cannot manage a project.
- Every bot has one owner. At first, this is the person who created it.

## When to use a bot

- Update a daily report at the same URL, even when the person in charge is away
- Post a finished report to a project from CI
- Keep an automated job running with the same settings when the person in charge changes

You do not need a bot to have an AI work for you. Use `login --preset agent` in the CLI to limit the AI to one project. That AI acts as your account.

## Create a bot

| Where                                          | Who can do it                      |
| ---------------------------------------------- | ---------------------------------- |
| **Bots** in **Settings**                       | The workspace owner and admins     |
| **Create a bot** in a project's members dialog | People who can manage that project |

1. Enter a name and choose the first project.
2. Select **Create bot**.
3. Save the token in the place where your automated job runs.

**The token is shown only once.** If you could not save it, reissue it. Use a token for one automated job only.

If you do not see **Create a bot**, bots are not available in your workspace.

## Add a bot to another project

![The project members dialog. Typing part of a name brings up a suggestion carrying a bot badge.](/guides/bots/project-members-bot.en.webp)

1. Open the members dialog of the project you want to add it to.
2. Enter the bot's name and select it.
3. Choose a role and save.

You need to be able to manage the project you are adding it to.

## Manage a bot

![The project members dialog. People and bots sit in one list, and a bot row's "…" menu offers Reissue token, Change owner, and Stop bot.](/guides/bots/members-bot-menu.en.webp)

| Action              | Who can do it                                    | What happens                                            |
| ------------------- | ------------------------------------------------ | ------------------------------------------------------- |
| Reissue token       | The bot's owner, the workspace owner, and admins | The old token stops working at once                     |
| Change owner        | The bot's owner, the workspace owner, and admins | The member you choose becomes its owner                 |
| Stop bot            | The bot's owner, the workspace owner, and admins | It loses every role and its token. You cannot undo this |
| Remove from project | People who can manage the project                | It stops working in that project only                   |

Files the bot posted stay in every case. Use **Bots** in **Settings**, or the bot's **…** menu in the project's member list.

## When a bot stops on its own

- Its owner leaves the workspace and no one takes over within 30 days
- It is unused for 90 days, and still unused 30 days after admins are told
- Every project it is in is archived

In the first two cases, admins are told before the bot stops.
