# Skill runner Worker

The Worker that runs skill scripts in containers. Its configuration is `cloudflare.config.ts`; the code lives in `apps/web/workers/skill-runner.ts` and the image in `apps/web/containers/skill-runner/`.

- The hourly cron deletes run outputs past their 24-hour expiry.
- There is one container per workspace slot, named `<workspace id>:<slot>`. Each starts as lite or basic from the script's declared size.

## Capacity

The gate Durable Object gives a workspace at most 2 (free), 5 (individual) or 20 (team) slots, and a container stops after 2 idle minutes. So the containers up at once are at most the slots of the workspaces that ran a script in the last 2 minutes: 20 while the skills flag is on for one Team workspace, or 20 GiB of memory if every one runs basic.

Durable Object-managed containers take no instance cap, so there is no per-application limit to set; the account's Containers limits are the ceiling. Compare the sum of slots with them before the flag reaches more workspaces. When the platform refuses to start a container, the run answers `runner-unavailable`.
