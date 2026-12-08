---
title: Bots join a project's member list
date: 2026-12-07
products: [web, cli]
kind: improve
details: guides-bots
---

A bot now joins a project's member list the way a person does, and what it can do there follows from its role in that project, View only or Can post. The separate list of places a bot may post to is gone. Every bot now has one owner, and the owner and the workspace admins can reissue its token, stop it, and hand it on.

<!-- more -->

Type a bot's name in a project's **Project members** and the suggestion carries a `bot` badge. Its address is never shown, so there is nothing to look up or type. Adding and removing is for people with Can manage in that project. A bot can be set to View only or Can post, never Can manage, and a project open to everyone in the workspace does not let a bot in on its own. To let a bot that already works in one project read another, somebody with Can manage in that other project adds it there.

Workspace admins create bots from **Settings > Bots**, and people with Can manage in a project create them with the **Create a bot** link in that project's **Project members**. Whoever creates a bot becomes its owner. Change owner is in **Settings > Bots** and in the "…" menu on the bot's row in the member list. When an owner leaves the workspace, the workspace admins are told and the bot stops after 30 days unless somebody takes it over. A bot nobody has used for 90 days stops 30 days after its own notice. Stopping a bot removes every role it held.

An agent, your own CLI credential narrowed to a single project, is unchanged and remains a separate thing: it acts as you and uses your roles.

[Bots and project roles](/guides/bots) explains the whole model.
